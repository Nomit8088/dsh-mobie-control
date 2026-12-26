import { useCallback, useLayoutEffect, useRef, useState, type ComponentRef } from "react";
import { AppState, Keyboard, type View } from "react-native";
import type { ReadingPosition } from "../../chat/bot-reading.ts";
import type { BotStore } from "../../store/bot-store.ts";
import type { ApprovalNavigation } from "../../store/notification-navigation.ts";
import type { useBotReading } from "./BotReading.tsx";
import type { BotTranscriptRow } from "./bot-transcript.ts";

type Options = {
  store: BotStore | null | undefined;
  navigation: ApprovalNavigation | undefined;
  scope: string;
  threadId: string | null;
  reading: ReturnType<typeof useBotReading>;
  rows: readonly BotTranscriptRow[];
  foreground: boolean;
  blocked: boolean;
  allowLookup: boolean;
  unavailable: () => void;
};

type Target = {
  scope: string;
  id: string;
  navigation: ApprovalNavigation | undefined;
  gesture: number;
  position: ReadingPosition;
  detail?: boolean;
};

type NativeView = ComponentRef<typeof View>;

/** Only a mounted card intersecting the current transcript (or a confirmed detail sheet)
 * can acknowledge a notification. Row indices and viewability callbacks are hints only. */
export function usePrivateApprovalLocation(options: Options) {
  const { navigation, scope, reading, store, threadId } = options;
  const latest = useRef(options);
  const current = useRef<Target | null>(null);
  const viewport = useRef<NativeView>(null);
  const cards = useRef(new Map<string, NativeView>());
  const [list, setList] = useState<"pending" | "history" | null>(null);
  const [detail, setDetail] = useState<Target | null>(null);
  const [focus, setFocus] = useState({ id: "", pulse: 0 });
  const [previous, setPrevious] = useState<ReadingPosition>();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  function valid(target: Target) {
    const page = latest.current;
    const active = store?.getSnapshot().active;
    return current.current === target && page.scope === target.scope && threadId === page.threadId && !!threadId
      && active?.connectionState === "connected" && !active.offlineReadOnly && !active.revokedReason && page.foreground && AppState.currentState === "active"
      && (active.activeThreadId ?? active.context?.threadId) === threadId && page.reading.gesture() === target.gesture
      && (!target.navigation || (target.navigation.sequence === page.navigation?.sequence && target.navigation.isCurrent()));
  }
  function finish(target: Target, result: Parameters<ApprovalNavigation["finish"]>[0]) {
    if (current.current !== target) return;
    if (result === "visible") {
      const active = store?.getSnapshot().active;
      const known = active?.privateCards?.some(card => card.source.threadId === threadId && card.confirmId === target.id)
        || (!target.detail && !!threadId && active?.pendingConfirmations.some(row => row.confirmation.confirmId === target.id
          && store?.isApprovalInThread(row.confirmation.turnId, threadId)));
      if (!valid(target) || latest.current.blocked || !known) result = "cancelled";
    }
    clearTimeout(timer.current);
    current.current = null;
    if (result === "visible" && !target.detail) {
      setFocus(before => ({ id: target.id, pulse: before.pulse + 1 }));
      setPrevious(target.position);
    }
    if (result !== "visible") {
      setDetail(null);
      if (result === "unavailable") latest.current.unavailable();
    }
    target.navigation?.finish(result);
  }
  function locate(id: string, nav?: ApprovalNavigation) {
    if (!store || !id || latest.current.scope !== scope || (nav && !nav.isCurrent())) return;
    Keyboard.dismiss();
    if (current.current) finish(current.current, "cancelled");
    setFocus(before => ({ id: "", pulse: before.pulse }));
    setList(null);
    setDetail(null);
    const target: Target = { id, scope, navigation: nav, position: reading.capture(), gesture: reading.gesture() };
    current.current = target;
    const until = Date.now() + 8000;
    const cursors = new Set<string>();
    let loading = false, checked = false, aligned = false, key: string | undefined;
    // Measuring an expanded group cannot prove the requested item was visible.
    const needsDetail = (row: BotTranscriptRow | undefined) => !!row?.approvals && (row.approvals.length !== 1
      || !row.pending || !!store.privateSteps.get(row.approvals[0]!.turnId)?.expanded);
    const poll = () => {
      if (current.current !== target) return;
      if (!valid(target)) return finish(target, "cancelled");
      if (Date.now() >= until) return finish(target, "unavailable");
      timer.current = setTimeout(poll, 80);
      const page = latest.current;
      if (loading || page.blocked || target.detail) return;
      const active = store.getSnapshot().active!;
      const index = page.rows.findIndex(row => row.kind === "confirmation" && (row.confirmId === id
        || row.approvals?.some(card => card.confirmId === id)));
      if (page.allowLookup && needsDetail(page.rows[index])) {
        target.detail = true;
        setDetail(target);
        return;
      }
      if (index < 0) {
        if (!page.allowLookup) {
          if (active.loadingHistory) return;
          return finish(target, "unavailable");
        }
        if (!checked && !active.privateCards?.some(card => card.confirmId === id)) {
          loading = checked = true;
          void store.loadPrivateCard(id).then(detail => {
            if (!valid(target)) return finish(target, "cancelled");
            if (!detail || detail.card.confirmId !== id || detail.card.source.threadId !== threadId) return finish(target, "unavailable");
            loading = false;
          }, () => finish(target, "unavailable"));
          return;
        }
        if (active.loadingHistory) return;
        const cursor = active.historyCursor;
        if (active.hasMoreHistory && cursor && cursors.size < 3 && !cursors.has(cursor)) {
          cursors.add(cursor);
          loading = true;
          void store.loadMoreHistory().then(() => { loading = false; }, () => finish(target, "unavailable"));
          return;
        }
        target.detail = true;
        setDetail(target);
        return;
      }
      const row = page.rows[index]!;
      if (row.key !== key) {
        aligned = false;
        key = row.key;
        page.reading.scrollToIndex(index, 0.5, true);
        target.gesture = page.reading.gesture();
        return;
      }
      const card = cards.current.get(id), listView = viewport.current;
      if (!card || !listView) return;
      if (!aligned) { aligned = page.reading.alignCard(row.key); return; }
      listView.measureInWindow((x, y, width, height) => {
        if (!valid(target) || width <= 0 || height <= 0) return;
        card.measureInWindow((cx, cy, cw, ch) => {
          if (!valid(target) || viewport.current !== listView || cards.current.get(id) !== card || latest.current.blocked
            || !latest.current.rows.some(item => item.key === key && item.confirmId === id && !needsDetail(item))) return;
          if (cw > 0 && cx < x + width && cx + cw > x && ch > 0
            && Math.min(y + height, cy + ch) - Math.max(y, cy) >= Math.min(ch * 0.5, height * 0.5)) finish(target, "visible");
          else aligned = false;
        });
      });
    };
    timer.current = setTimeout(poll, 100);
  }
  useLayoutEffect(() => { latest.current = { ...options, blocked: options.blocked || !!list }; }, [options, list]);
  useLayoutEffect(() => {
    setList(null);
    setPrevious(undefined);
    setDetail(null);
    setFocus({ id: "", pulse: 0 });
    return () => {
      clearTimeout(timer.current);
      const target = current.current;
      current.current = null;
      target?.navigation?.finish("cancelled");
    };
  }, [scope]);
  useLayoutEffect(() => {
    if (!navigation?.isCurrent()) return;
    if (!navigation.threadId || !navigation.confirmId) {
      setList("pending");
      navigation.finish("cancelled");
    } else if (navigation.threadId === threadId) locate(navigation.confirmId, navigation);
    else navigation.finish("unavailable");
  }, [navigation?.sequence, scope]);

  const bind = useCallback((id: string, view: NativeView | null) => {
    if (view) cards.current.set(id, view);
    else cards.current.delete(id);
  }, []);
  return { bind, viewport, focus, setList, list, locate,
    goBack: previous && (() => { setPrevious(undefined); reading.restore(previous); }),
    detail: detail?.scope === scope ? {
      confirmId: detail.id,
      onShown: () => finish(detail, "visible"),
      onUnavailable: () => finish(detail, "unavailable"),
      onClose: () => { finish(detail, "cancelled"); setDetail(null); },
    } : null,
  };
}
