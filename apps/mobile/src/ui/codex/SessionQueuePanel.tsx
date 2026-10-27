/**
 * Mounted only by ChatScreen: owns the sheet's open state and the two queue
 * mutations, and passes nothing but view data to the presentational components.
 *
 * Keeping the store wiring here (rather than in `ChatScreen`) means the chat
 * screen only gains one element on its card rail — `ChatScreen` is edited
 * concurrently by other work streams, so its integration point stays a single
 * line.
 */
import { useState } from "react";
import { Keyboard } from "react-native";
import { useAppStore } from "../../store/AppStoreProvider.tsx";
import { SessionQueueSheet, SessionQueueStrip } from "./SessionQueue.tsx";

export function SessionQueuePanel() {
  const phase = useAppStore((s) => s.phase);
  const chat = useAppStore((s) => s.chat);
  const pending = useAppStore((s) => s.pendingQueue);
  const queueCapability = useAppStore((s) => s.queueCapability);
  const queueViewCapability = useAppStore((s) => s.queueViewCapability);
  const queueBusy = useAppStore((s) => s.queueBusy);
  const queueError = useAppStore((s) => s.queueError);
  const refreshMetrics = useAppStore((s) => s.refreshSessionMetrics);
  const removeQueued = useAppStore((s) => s.removeQueuedMessage);
  const steerQueued = useAppStore((s) => s.steerQueuedMessage);
  const [visible, setVisible] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const online = phase.kind === "ready";
  const busy = chat?.streaming !== undefined;
  const view = chat?.queue;

  async function refresh() {
    if (!online || refreshing) return;
    setRefreshing(true);
    try {
      await refreshMetrics();
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <>
      <SessionQueueStrip
        view={view}
        pending={pending}
        online={online}
        supported={queueViewCapability}
        {...(queueError === undefined ? {} : { error: queueError })}
        busy={busy}
        onPress={() => {
          Keyboard.dismiss();
          setVisible(true);
          // Opening the sheet re-reads the projection: the 5s poll may be stale and
          // the user is explicitly asking "what is queued right now?".
          void refresh();
        }}
      />
      <SessionQueueSheet
        visible={visible}
        onClose={() => setVisible(false)}
        view={view}
        pending={pending}
        online={online}
        supported={queueViewCapability}
        canMutate={queueCapability}
        busy={busy}
        busyItemId={queueBusy}
        loading={refreshing}
        onRefresh={() => void refresh()}
        onRemove={(itemId) => void removeQueued(itemId)}
        onSteer={(itemId) => void steerQueued(itemId)}
      />
    </>
  );
}
