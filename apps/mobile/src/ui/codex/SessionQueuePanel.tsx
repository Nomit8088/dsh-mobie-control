/** Store wiring for the session queue strip and sheet. */
import { useEffect, useRef, useState } from "react";
import { Keyboard } from "react-native";
import { chatTurnActive } from "../../chat/index.ts";
import { useAppStore } from "../../store/AppStoreProvider.tsx";
import { SessionQueueSheet, SessionQueueStrip } from "./SessionQueue.tsx";

export function SessionQueuePanel({ compact = false }: { compact?: boolean } = {}) {
  const phase = useAppStore((s) => s.phase);
  const chat = useAppStore((s) => s.chat);
  const pending = useAppStore((s) => s.pendingQueue);
  const queueCapability = useAppStore((s) => s.queueCapability);
  const queueViewCapability = useAppStore((s) => s.queueViewCapability);
  const queueBusy = useAppStore((s) => s.queueBusy);
  const queueAction = useAppStore((s) => s.queueAction);
  const queueError = useAppStore((s) => s.queueError);
  const refreshMetrics = useAppStore((s) => s.refreshSessionMetrics);
  const removeQueued = useAppStore((s) => s.removeQueuedMessage);
  const hostId = useAppStore((s) => s.currentHostId);
  const editQueued = useAppStore((s) => s.editQueuedMessage);
  const steerQueued = useAppStore((s) => s.steerQueuedMessage);
  const [visible, setVisible] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const refreshFlight = useRef<object | null>(null);
  const sessionId = chat?.sessionId;
  const scopeKey = `${hostId}:${phase.kind === "ready" ? `${phase.hostBootId}:${phase.generation}` : phase.kind}:${sessionId}`;

  useEffect(() => {
    setVisible(false);
    setRefreshing(false);
    refreshFlight.current = null;
    return () => { refreshFlight.current = null; };
  }, [scopeKey]);

  const online = phase.kind === "ready";
  const busy = chatTurnActive(chat);
  const view = chat?.queue;

  async function refresh() {
    if (!online || refreshFlight.current !== null) return;
    const flight = {};
    refreshFlight.current = flight;
    setRefreshing(true);
    try {
      await refreshMetrics();
    } finally {
      if (refreshFlight.current === flight) {
        refreshFlight.current = null;
        setRefreshing(false);
      }
    }
  }

  return (
    <>
      <SessionQueueStrip
        compact={compact}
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
        key={scopeKey}
        visible={visible}
        onClose={() => setVisible(false)}
        view={view}
        pending={pending}
        online={online}
        supported={queueViewCapability}
        canMutate={queueCapability}
        busy={busy}
        busyItemId={queueBusy}
        action={queueAction}
        {...(queueError === undefined ? {} : { error: queueError })}
        loading={refreshing}
        onRefresh={() => void refresh()}
        onEdit={(itemId, text) => editQueued(itemId, text)}
        onRemove={(itemId) => void removeQueued(itemId)}
        onSteer={(itemId) => void steerQueued(itemId)}
      />
    </>
  );
}
