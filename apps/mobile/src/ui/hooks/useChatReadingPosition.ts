import { useEffect, useMemo, useRef, useState } from "react";
import { AppState, type FlatList, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import type { KeyValueStore } from "../../contracts/storage.ts";
import type { ChatRowModel, ChatRowPendingCard } from "../../chat/reducer.ts";
import {
  chatReadingHasNewContent, chatReadingScopeKey, chatRowAnchor, emptyChatReadingState,
  findChatReadingAnchor, getChatReadingRepository, isChatReadingRowExpanded, planChatReadingRestore,
  type ChatReadingScope, type ChatReadingState,
} from "../../chat/reading-position.ts";

type RestoreStatus = "loading" | "restoring" | "scrolling" | "ready" | "paused" | "unavailable" | "retry";
interface ReadingController {
  state: ChatReadingState;
  status: RestoreStatus;
  live: boolean;
  hydrated: boolean;
  dirty: boolean;
  pages: number;
  inFlight: boolean;
  failures: number;
  unread: boolean;
  streamToken: string;
  pageBefore: string | null;
  visibleAnchor: ChatReadingState["anchor"];
  visibleIndex: number | null;
  timer?: ReturnType<typeof setTimeout>;
  retryTimer?: ReturnType<typeof setTimeout>;
}

export function useChatReadingPosition<Card extends ChatRowPendingCard>(options: {
  scope: ChatReadingScope | null;
  storage?: KeyValueStore;
  rows: readonly ChatRowModel<Card>[];
  latestSeq: number | null;
  streamToken: string;
  historyReady: boolean;
  hasMore: boolean;
  loadingHistory: boolean;
  loadOlderHistory: () => Promise<void>;
  online: boolean;
}) {
  const [, render] = useState(0);
  const listRef = useRef<FlatList<ChatRowModel<Card>>>(null);
  const scopeKey = options.scope ? chatReadingScopeKey(options.scope) : "local-draft";
  const repository = useMemo(() => options.storage ? getChatReadingRepository(options.storage) : null, [options.storage]);
  const controller = useMemo<ReadingController>(() => ({
    state: emptyChatReadingState(), status: "loading", live: true, hydrated: false,
    dirty: false, pages: 0, inFlight: false, failures: 0, unread: false, streamToken: options.streamToken,
    pageBefore: null, visibleAnchor: null, visibleIndex: null,
  }), [scopeKey, repository]);
  const current = useRef(options);
  current.current = options;
  const publish = () => { if (controller.live) render((version) => version + 1); };
  function flush(): void {
    clearTimeout(controller.timer);
    controller.timer = undefined;
    if (!controller.hydrated || !controller.dirty || !repository || !options.scope) return;
    controller.dirty = false;
    void repository.save(options.scope, controller.state).catch(() => {
      controller.dirty = true;
    });
  }
  function changed(): void {
    controller.dirty = true;
    clearTimeout(controller.timer);
    controller.timer = setTimeout(flush, 700);
  }

  useEffect(() => {
    controller.live = true;
    let cancelled = false;
    const restore = repository && options.scope ? repository.get(options.scope) : Promise.resolve(null);
    void restore.then((saved) => {
      if (cancelled || controller.hydrated) return;
      controller.state = saved ?? emptyChatReadingState();
      controller.hydrated = true;
      controller.status = "restoring";
      publish();
    }).catch(() => {
      if (cancelled || controller.hydrated) return;
      // A failed read must not overwrite a potentially recoverable saved anchor.
      controller.status = "retry";
      publish();
    });
    const subscription = AppState.addEventListener("change", (state) => { if (state !== "active") flush(); });
    return () => {
      cancelled = true;
      controller.live = false;
      clearTimeout(controller.retryTimer);
      flush();
      subscription.remove();
    };
  }, [controller]);

  function finishScroll(): void {
    clearTimeout(controller.retryTimer);
    controller.retryTimer = setTimeout(() => {
      if (!controller.live || controller.status !== "scrolling") return;
      controller.status = "ready";
      controller.failures = 0;
      publish();
    }, 180);
  }
  function restoreRow(index: number): void {
    if (!listRef.current) return;
    controller.status = "scrolling";
    // The list may synchronously call onScrollToIndexFailed for an unmeasured row.
    finishScroll();
    listRef.current.scrollToIndex({ index, animated: false, viewPosition: 0 });
    publish();
  }

  useEffect(() => {
    if (!controller.hydrated || !options.historyReady || controller.inFlight || controller.status !== "restoring") return;
    if (controller.pageBefore !== null) {
      const progressed = options.rows.map((row) => row.key).join("\n") !== controller.pageBefore;
      controller.pageBefore = null;
      if (!progressed) { controller.status = "paused"; publish(); return; }
    }
    const plan = planChatReadingRestore(controller.state, options.rows, options.hasMore, controller.pages);
    if (plan.kind === "bottom") {
      listRef.current?.scrollToOffset({ offset: 0, animated: false });
      controller.status = "ready";
      controller.state.latestSeq = options.latestSeq;
      changed();
      publish();
    } else if (plan.kind === "row") restoreRow(plan.index);
    else if (plan.kind === "load") {
      if (options.loadingHistory) return;
      if (!options.online) { controller.status = "paused"; publish(); return; }
      controller.pages += 1;
      controller.inFlight = true;
      controller.pageBefore = options.rows.map((row) => row.key).join("\n");
      void options.loadOlderHistory().catch(() => {
        if (controller.status === "restoring") controller.status = "paused";
      }).finally(() => {
        controller.inFlight = false;
        publish();
      });
    } else { controller.status = plan.kind; publish(); }
  }, [controller, controller.status, controller.pages, controller.inFlight, options.rows, options.historyReady, options.hasMore, options.loadingHistory, options.online]);

  useEffect(() => {
    if (!controller.hydrated) return;
    const streamChanged = options.streamToken !== controller.streamToken;
    controller.streamToken = options.streamToken;
    if (chatReadingHasNewContent(controller.state, options.latestSeq, streamChanged)) {
      if (!controller.unread) { controller.unread = true; publish(); }
    }
    if (controller.state.following && controller.state.latestSeq !== options.latestSeq) {
      controller.state.latestSeq = options.latestSeq;
      changed();
    }
  }, [controller, controller.hydrated, options.latestSeq, options.streamToken]);

  useEffect(() => {
    if (controller.status !== "ready" || controller.state.following || !controller.state.anchor || !options.historyReady) return;
    if (findChatReadingAnchor(options.rows, controller.state.anchor) >= 0) return;
    // A reconnect can replace the loaded window without changing the session scope.
    controller.status = "restoring";
    controller.pages = 0;
    controller.pageBefore = null;
    publish();
  }, [controller, options.rows, options.historyReady]);

  const callbacks = useMemo(() => ({
    onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (controller.status !== "ready") return;
      const following = event.nativeEvent.contentOffset.y <= 80;
      if (following === controller.state.following) return;
      controller.state.following = following;
      if (!following && controller.visibleAnchor) controller.state.anchor = controller.visibleAnchor;
      if (following) {
        controller.unread = false;
        controller.state.latestSeq = current.current.latestSeq;
      }
      changed();
      publish();
    },
    onViewableItemsChanged: ({ viewableItems }: { viewableItems: { item: ChatRowModel<Card>; index?: number | null; isViewable: boolean }[] }) => {
      const visible = viewableItems.filter((token) => token.isViewable && chatRowAnchor(token.item) !== null)
        .sort((a, b) => (a.index ?? Infinity) - (b.index ?? Infinity));
      const anchor = visible[0] ? chatRowAnchor(visible[0].item) : null;
      controller.visibleAnchor = anchor;
      const visibleIndex = visible[0]?.index ?? null;
      if (visibleIndex !== controller.visibleIndex) { controller.visibleIndex = visibleIndex; publish(); }
      if (controller.status !== "ready" || controller.state.following) return;
      if (!anchor || (anchor.rowKey === controller.state.anchor?.rowKey && anchor.itemId === controller.state.anchor.itemId)) return;
      controller.state.anchor = anchor;
      changed();
    },
    onScrollToIndexFailed: (info: { index: number; highestMeasuredFrameIndex: number; averageItemLength: number }) => {
      if (controller.status !== "scrolling") return;
      clearTimeout(controller.retryTimer);
      controller.failures += 1;
      if (controller.failures >= 3) { controller.status = "retry"; publish(); return; }
      listRef.current?.scrollToOffset({ offset: Math.max(0, info.averageItemLength * info.index), animated: false });
      controller.retryTimer = setTimeout(() => {
        if (!controller.live) return;
        controller.status = "restoring";
        publish();
      }, 140);
    },
    onContentSizeChange: () => {
      if (controller.status === "ready" && controller.state.following) listRef.current?.scrollToOffset({ offset: 0, animated: false });
    },
    onScrollBeginDrag: () => {
      if (!controller.live || controller.status === "ready") return;
      clearTimeout(controller.retryTimer);
      // Scrolling is an explicit choice to read the currently loaded window.
      controller.hydrated = true;
      controller.status = "ready";
      controller.state.following = false;
      controller.state.latestSeq = current.current.latestSeq;
      controller.state.anchor = controller.visibleAnchor;
      changed();
      publish();
    },
  }), [controller]);

  function jumpToRow(index: number): void {
    if (index <= 0) { goToBottom(); return; }
    clearTimeout(controller.retryTimer);
    controller.hydrated = true;
    controller.status = "ready";
    controller.state.following = false;
    listRef.current?.scrollToIndex({ index, animated: false, viewPosition: 1 });
    changed();
    publish();
  }
  function goToBottom(): void {
    clearTimeout(controller.retryTimer);
    controller.hydrated = true;
    controller.state.following = true;
    controller.state.anchor = null;
    controller.state.latestSeq = options.latestSeq;
    controller.status = "ready";
    controller.unread = false;
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
    changed();
    publish();
  }
  function retryRestore(): void {
    controller.pages = 0;
    controller.failures = 0;
    controller.pageBefore = null;
    if (!controller.hydrated && repository && options.scope) {
      controller.status = "loading";
      void repository.get(options.scope).then((saved) => {
        if (!controller.live || controller.hydrated) return;
        controller.state = saved ?? emptyChatReadingState();
        controller.hydrated = true;
        controller.status = "restoring";
        publish();
      }).catch(() => { if (controller.live && !controller.hydrated) { controller.status = "retry"; publish(); } });
    } else controller.status = "restoring";
    publish();
  }
  function toggleRow(key: string): void {
    const expanded = new Set(controller.state.expandedRows);
    const row = options.rows.find((item) => item.key === key);
    if (row && isChatReadingRowExpanded(row, expanded)) {
      expanded.delete(key);
      if (row.kind === "tool-group") for (const item of row.items) expanded.delete("tool-group:" + item.id);
    } else expanded.add(key);
    controller.state.expandedRows = [...expanded].slice(-64);
    changed();
    publish();
  }
  const savedExpanded = new Set(controller.state.expandedRows);
  return {
    listRef, listKey: scopeKey, ...callbacks,
    viewabilityConfig: useMemo(() => ({ itemVisiblePercentThreshold: 10, minimumViewTime: 100 }), []),
    expandedRows: new Set(options.rows.filter((row) => isChatReadingRowExpanded(row, savedExpanded)).map((row) => row.key)), toggleRow,
    following: controller.state.following, unread: controller.unread, status: controller.status,
    visibleIndex: controller.visibleIndex, goToBottom, jumpToRow, retryRestore, flush,
  };
}
