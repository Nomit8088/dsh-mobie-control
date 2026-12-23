import { useLayoutEffect, useMemo, useReducer, type ComponentProps, type RefObject } from "react";
import { Pressable, View, type FlatList, type FlatListProps, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { cardOffset, readingAnchor, readingIndex, visibleAnchors, type ReadingAnchor, type ReadingCell, type ReadingPosition } from "../../chat/bot-reading.ts";
import type { BotTranscriptRow } from "./bot-transcript.ts";
import { ChatReveal } from "./ChatEffects.tsx";
import { ChevronDownIcon } from "./icons.tsx";
import { useCodexColors } from "./tokens.ts";

type Options = {
  scope: string;
  rows: readonly BotTranscriptRow[];
  listRef: RefObject<FlatList<BotTranscriptRow> | null>;
  bodyRevision: number;
  reduceMotion: boolean;
  enabled: boolean;
  positions?: Map<string, ReadingPosition> | undefined;
};
type ListProps = FlatListProps<BotTranscriptRow>;
type CellProps = ComponentProps<NonNullable<ListProps["CellRendererComponent"]>>;
type Scroll = NativeSyntheticEvent<NativeScrollEvent>;

export function useBotReading(options: Options) {
  const [, redraw] = useReducer(value => value + 1, 0);
  const session = useMemo(() => createSession(options, redraw), [options.scope, options.enabled, options.listRef, options.positions]);
  useLayoutEffect(() => session.mount(), [session]);
  useLayoutEffect(() => session.update(options), [session, options.rows, options.bodyRevision, options.reduceMotion]);
  return { ...session.controls, ...session.indicator };
}

// Keep measurement callbacks and the cell component stable across streaming renders.
function createSession(initial: Options, redraw: () => void) {
  const { listRef, enabled, positions, scope } = initial;
  let { rows, bodyRevision, reduceMotion } = initial;
  const cells = new Map<string, ReadingCell>();
  const indicator = { showLatest: false, hasNewBody: false };
  let active = false, moving = false, following = true, returning = false;
  let offset = 0, viewport = 0;
  let anchor: ReadingAnchor | undefined;
  let adjacent: ReadingAnchor[] = [];
  let restoring = positions?.get(scope);
  let gesture = 0;
  let frame: number | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let target: { row: ReadingCell["row"]; viewPosition: number; attempts: number; instant: boolean } | undefined;

  function show(showLatest: boolean, hasNewBody = indicator.hasNewBody) {
    if (showLatest === indicator.showLatest && hasNewBody === indicator.hasNewBody) return;
    Object.assign(indicator, { showLatest, hasNewBody });
    redraw();
  }
  function cancel() {
    returning = false;
    if (frame !== undefined) cancelAnimationFrame(frame);
    if (retry !== undefined) clearTimeout(retry);
    frame = retry = target = anchor = undefined;
    adjacent = [];
    restoring = undefined;
  }
  function remember() {
    anchor = following ? undefined : readingAnchor(cells.values(), offset, viewport);
    adjacent = anchor ? visibleAnchors(cells.values(), offset, viewport).filter(item => item.row.key !== anchor!.row.key) : [];
  }
  function capture(): ReadingPosition {
    return { following, hasNewBody: indicator.hasNewBody, anchors: anchor ? [anchor, ...adjacent] : [] };
  }
  function restore(position: ReadingPosition) {
    if (!active) return;
    if (position.following) return scrollToLatest(false);
    const saved = position.anchors.find(item => readingIndex(rows, item.row) >= 0);
    if (!saved) return;
    const index = readingIndex(rows, saved.row);
    if (!cells.has(rows[index]!.key)) scrollToIndex(index, 0.5, true);
    else cancel();
    moving = following = false;
    anchor = saved;
    adjacent = position.anchors.filter(item => item !== saved);
    restoring = position;
    show(true, indicator.hasNewBody || position.hasNewBody);
    reflow();
  }
  function correct() {
    frame = undefined;
    if (!active || moving || returning) return;
    if (following) {
      if (offset > 0) scrollToLatest(false);
      return;
    }
    if (anchor && readingIndex(rows, anchor.row) < 0) anchor = adjacent.find(item => readingIndex(rows, item.row) >= 0);
    if (anchor) {
      const key = rows[readingIndex(rows, anchor.row)]?.key;
      const cell = key && cells.get(key);
      if (key && !cell) return; // Wait for the replacement chapter's own measurement.
      if (cell) {
        restoring = undefined;
        const next = Math.max(0, cell.y + cell.height - viewport + anchor.top);
        if (Math.abs(next - offset) >= 1) {
          offset = next;
          listRef.current?.scrollToOffset({ offset, animated: false });
        }
      }
    }
    remember();
  }
  function reflow() {
    if (active && !moving && !returning && (!following || offset > 0) && frame === undefined) {
      frame = requestAnimationFrame(correct);
    }
  }
  function CellRendererComponent({ item, style, onLayout, onFocusCapture, children }: CellProps) {
    useLayoutEffect(() => () => { cells.delete(item.key); }, [item.key]);
    return <View style={style} onFocusCapture={onFocusCapture} onLayout={event => {
      const { y, height } = event.nativeEvent.layout;
      const { key, groupKey, start } = item;
      cells.set(key, { row: { key, groupKey, start }, y, height });
      onLayout?.(event);
      reflow();
    }}>{children}</View>;
  }
  function scroll(event: Scroll) {
    if (!active) return;
    offset = Math.max(0, event.nativeEvent.contentOffset.y);
    if (restoring) return;
    if (returning && offset > 0) return;
    returning = false;
    following = !moving && offset === 0;
    show(offset > 0, offset > 0 && indicator.hasNewBody);
    if (frame === undefined) remember();
  }
  function begin(event: Scroll) {
    if (!active) return;
    cancel();
    moving = true;
    following = false;
    scroll(event);
  }
  function settle() {
    frame = undefined;
    if (!active) return;
    moving = false;
    following = offset === 0;
    if (following) show(false, false);
    remember();
  }
  function scrollToLatest(animated: boolean) {
    if (!active) return;
    gesture++;
    cancel();
    moving = false;
    following = true;
    returning = animated && !reduceMotion && offset > 0;
    offset = 0;
    show(false, false);
    listRef.current?.scrollToOffset({ offset, animated: animated && !reduceMotion });
  }
  function scrollToIndex(index: number, viewPosition = 0.75, instant = false) {
    const row = rows[index];
    if (!active || !row) return;
    gesture++;
    cancel();
    moving = following = false;
    const { key, groupKey, start } = row;
    target = { row: { key, groupKey, start }, viewPosition, attempts: 0, instant };
    listRef.current?.scrollToIndex({ index, animated: !instant && !reduceMotion, viewPosition });
  }
  function alignCard(key: string) {
    const cell = cells.get(key);
    if (!active || moving || !viewport || !cell?.height) return false;
    cancel();
    const next = cardOffset(cell, viewport);
    if (Math.abs(next - offset) >= 1) {
      offset = next;
      listRef.current?.scrollToOffset({ offset, animated: false });
    }
    remember();
    return true;
  }
  function resume() {
    if (!active || !restoring || !viewport || !rows.length || anchor) return;
    const saved = restoring;
    if (!saved.anchors.some(item => readingIndex(rows, item.row) >= 0)) return;
    restoring = undefined;
    restore(saved);
  }
  const listProps = {
    CellRendererComponent, scrollEventThrottle: 16, onScroll: scroll,
    onScrollBeginDrag(event) { gesture++; begin(event); },
    onScrollEndDrag(event) {
      if (!active) return;
      scroll(event);
      // Native momentum starts after end-drag. Never restore follow during that gap.
      frame = requestAnimationFrame(settle);
    },
    onMomentumScrollBegin(event) { if (!returning) begin(event); },
    onMomentumScrollEnd(event) {
      if (!active) return;
      returning = false;
      if (frame !== undefined) cancelAnimationFrame(frame);
      scroll(event);
      settle();
    },
    onLayout(event) { viewport = event.nativeEvent.layout.height; resume(); reflow(); },
    onContentSizeChange: reflow,
    onScrollToIndexFailed({ index, averageItemLength }) {
      if (!active || !target) return;
      const { row, viewPosition, instant } = target;
      if (++target.attempts > 4) { cancel(); remember(); return; }
      if (retry !== undefined) clearTimeout(retry);
      listRef.current?.scrollToOffset({ offset: Math.max(0, averageItemLength * index), animated: false });
      retry = setTimeout(() => {
        retry = undefined;
        const current = readingIndex(rows, row);
        if (active && current >= 0) listRef.current?.scrollToIndex({ index: current, animated: !instant && !reduceMotion, viewPosition });
      }, 80);
    },
  } satisfies Partial<ListProps>;
  return {
    indicator, controls: { listProps: enabled ? listProps : {}, scrollToLatest, scrollToIndex, capture, restore,
      alignCard, gesture: () => gesture },
    mount() {
      active = enabled;
      return () => {
        if (active && positions) {
          if (following || !anchor) positions.delete(scope);
          else positions.set(scope, capture());
        }
        active = false; cancel();
      };
    },
    update(next: Options) {
      rows = next.rows;
      resume();
      reduceMotion = next.reduceMotion;
      if (active && !following && next.bodyRevision > bodyRevision) show(indicator.showLatest, true);
      bodyRevision = next.bodyRevision;
    },
  };
}

export function BotLatestButton({ hasNewBody, onPress }: { hasNewBody: boolean; onPress: () => void }) {
  const colors = useCodexColors();
  return <ChatReveal enter style={{ position: "absolute", right: 11, bottom: 7 }}>
    <Pressable accessibilityRole="button" accessibilityLabel={hasNewBody ? "有新内容，回到最新" : "回到最新"}
      onPress={onPress} style={{ width: 48, height: 48, alignItems: "center", justifyContent: "center" }}>
      <View style={{ width: 38, height: 38, borderRadius: 19, alignItems: "center", justifyContent: "center",
        backgroundColor: colors.bgElevated, borderColor: colors.borderStrong, borderWidth: 1, elevation: 2 }}>
        <ChevronDownIcon size={20} color={colors.text} />
        {hasNewBody ? <View style={{ position: "absolute", top: 0, right: 0, width: 9, height: 9,
          borderRadius: 5, backgroundColor: colors.accent }} /> : null}
      </View>
    </Pressable>
  </ChatReveal>;
}
