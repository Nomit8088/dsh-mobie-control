/**
 * Session queue surface: an inset card strip on the session card rail, plus a
 * `CodexSheet` drill-down listing the pending inbox (protocol §5.13).
 *
 * Deliberately mirrors `SessionActivityStrip` / `SessionActivitySheet`
 * (`./SessionActivity.tsx`): the chat page keeps three distinct surfaces — title
 * bar / session cards / conversation canvas (docs/mobile-ui-chatgpt-style.md
 * §2.1) — so the queue entry must read as a card on the rail, not as a message.
 *
 * Every string here is derived from a three-state {@link SessionQueueView}:
 * `unsupported` / `unknown` / `ready`. There is no code path that turns "the host
 * did not tell us" into "0 queued" — see `./queue-view-model.ts`.
 */
import { ActivityIndicator, Pressable, Text, View } from "react-native";

import type { QueuedMessageView, SessionQueueView } from "../../chat/queue.ts";
import { queueEmptyExplanation, queueStripSummary } from "../../chat/queue.ts";
import { ActionButton, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { ChevronRightIcon, RefreshIcon } from "./icons.tsx";
import { metrics, SECTION_CARD_GAP, SECTION_CARD_INSET, useCodexColors } from "./tokens.ts";
import {
  queueBusyLabel,
  queueRows,
  queueStripCount,
  shouldShowQueueStrip,
  type QueueRowView,
} from "./queue-view-model.ts";

export interface SessionQueueStripProps {
  view: SessionQueueView | undefined;
  /** Optimistic rows awaiting host confirmation (never fabricated, always keyed by requestId). */
  pending: readonly QueuedMessageView[];
  online: boolean;
  supported: boolean;
  error?: string;
  busy: boolean;
  onPress: () => void;
}

/**
 * Quiet one-line summary. Returns null only before the phone has read any
 * projection for this session (see {@link shouldShowQueueStrip}), so the rail
 * never flickers a placeholder card on a brand-new session.
 */
export function SessionQueueStrip({
  view,
  pending,
  online,
  supported,
  error,
  busy,
  onPress,
}: SessionQueueStripProps) {
  const colors = useCodexColors();
  if (!shouldShowQueueStrip(view, online)) return null;
  const resolved: SessionQueueView = view ?? { status: "unknown", reason: "absent" };
  const count = queueStripCount(resolved, pending.length);
  const summary = queueStripSummary(resolved, pending.length, {
    online,
    supported,
    ...(error === undefined ? {} : { error }),
  });
  const active = online && count !== undefined && count > 0;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`待发送队列，${summary}，点击查看`}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 9,
        marginHorizontal: SECTION_CARD_INSET,
        marginTop: SECTION_CARD_GAP,
        paddingHorizontal: metrics.space.md,
        minHeight: 44,
        borderRadius: metrics.radius.card - 4,
        borderWidth: 1,
        borderColor: pressed ? colors.borderStrong : colors.border,
        backgroundColor: pressed ? colors.bgRow : colors.bgSection,
      })}
    >
      <SectionCardMark active={active} />
      <Text style={text(metrics.font.small, { color: colors.textSecondary, weight: "500" })}>待发送队列</Text>
      <Text
        numberOfLines={1}
        style={text(metrics.font.tiny, { color: error !== undefined ? colors.warn : colors.textTertiary, flex: 1 })}
      >
        {summary}
      </Text>
      {active && busy ? <Text style={text(metrics.font.micro, { color: colors.textTertiary })}>生成中</Text> : null}
      {count !== undefined && count > 0 ? (
        <Text style={text(metrics.font.micro, { color: colors.textSecondary })}>{count}</Text>
      ) : null}
      <ChevronRightIcon size={12} color={colors.textTertiary} />
    </Pressable>
  );
}

export interface SessionQueueSheetProps {
  visible: boolean;
  onClose: () => void;
  view: SessionQueueView | undefined;
  pending: readonly QueuedMessageView[];
  online: boolean;
  supported: boolean;
  error?: string;
  /** Host advertises `session/queue`: remove/steer are offered only then. */
  canMutate: boolean;
  /** A live turn is running, which is the only time a steer can be accepted. */
  busy: boolean;
  /** The item id of the mutation currently in flight, if any. */
  busyItemId: string | null;
  loading: boolean;
  onRefresh: () => void;
  onRemove: (itemId: string) => void;
  onSteer: (itemId: string) => void;
}

export function SessionQueueSheet(props: SessionQueueSheetProps) {
  const colors = useCodexColors();
  const resolved: SessionQueueView = props.view ?? { status: "unknown", reason: "absent" };
  const rows = queueRows(resolved, props.pending, {
    canMutate: props.canMutate && props.online,
    busy: props.busy,
    busyItemId: props.busyItemId,
  });
  const count = queueStripCount(resolved, props.pending.length);
  return (
    <CodexSheet
      visible={props.visible}
      onClose={props.onClose}
      title="待发送队列"
      subtitle={`繁忙时发送的指令会先进入队列 · ${queueBusyLabel(props.busy)}`}
      bottomInset={12}
    >
      <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <Text style={text(metrics.font.small, { color: colors.textSecondary, flex: 1 })}>
            {count === undefined ? "队列状态未知" : count === 0 ? "没有排队消息" : `共 ${String(count)} 条`}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="刷新队列"
            accessibilityState={{ disabled: !props.online || props.loading }}
            disabled={!props.online || props.loading}
            onPress={props.onRefresh}
            style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
          >
            {props.loading ? (
              <ActivityIndicator size="small" color={colors.textSecondary} />
            ) : (
              <RefreshIcon size={16} color={props.online ? colors.textSecondary : colors.textTertiary} />
            )}
          </Pressable>
        </View>

        {!props.online ? <QueueNotice message="电脑连接已断开，恢复连接后可继续查看队列。" /> : null}
        {props.error !== undefined ? <QueueNotice message={props.error} error /> : null}
        {props.online && !props.supported ? (
          <QueueNotice message="这台电脑没有提供会话队列投影，无法显示排队消息。" />
        ) : null}

        {/*
          The empty/unavailable explanation comes from the view model so that
          "unsupported", "unknown" and "genuinely empty" can never share copy.
        */}
        {rows.length === 0 && !props.loading ? (
          <QueueEmpty view={resolved} online={props.online} supported={props.supported} />
        ) : null}

        {rows.map((row) => (
          <QueueRow
            key={row.id}
            row={row}
            busyItemId={props.busyItemId}
            online={props.online}
            onRemove={props.onRemove}
            onSteer={props.onSteer}
          />
        ))}

        <Text style={text(metrics.font.micro, { color: colors.textTertiary, lineHeight: 19 })}>
          「下一回合」在当前回合结束后开始；「下一步执行」会在当前回合的下一个步骤边界插入。
          队列状态来自电脑端的会话投影，这里不会显示推测的条目。
        </Text>
      </View>
    </CodexSheet>
  );
}

function QueueRow({
  row,
  busyItemId,
  online,
  onRemove,
  onSteer,
}: {
  row: QueueRowView;
  busyItemId: string | null;
  online: boolean;
  onRemove: (itemId: string) => void;
  onSteer: (itemId: string) => void;
}) {
  const colors = useCodexColors();
  const working = busyItemId === row.id;
  const anyBusy = busyItemId !== null;
  return (
    <View
      style={{
        gap: 8,
        paddingVertical: 12,
        paddingHorizontal: 2,
        borderBottomWidth: 1,
        borderBottomColor: colors.hairline,
        opacity: row.pending ? 0.72 : 1,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View
          style={{
            width: 7,
            height: 7,
            borderRadius: 4,
            backgroundColor: row.pending ? colors.warn : colors.online,
          }}
        />
        <Text style={text(metrics.font.micro, { color: row.pending ? colors.warn : colors.textSecondary })}>
          {row.pending ? "等待电脑确认" : row.targetLabel}
        </Text>
      </View>
      <Text selectable style={text(metrics.font.body, { color: colors.text, lineHeight: 22 })}>
        {row.text}
      </Text>
      {row.pending ? (
        <Text style={text(metrics.font.micro, { color: colors.textTertiary, lineHeight: 18 })}>
          指令已被电脑受理，正在等待队列投影确认；确认后才可以移除或打断。
        </Text>
      ) : (
        <View style={{ flexDirection: "row", gap: 8 }}>
          {row.canSteer ? (
            <ActionButton
              label={working ? "正在打断…" : "立即打断并发送"}
              variant="secondary"
              size="sm"
              disabled={!online || anyBusy}
              accessibilityLabel={`立即打断并发送：${row.text}`}
              onPress={() => onSteer(row.id)}
            />
          ) : null}
          {row.canRemove ? (
            <ActionButton
              label={working ? "正在移除…" : "从队列移除"}
              variant="danger"
              size="sm"
              disabled={!online || anyBusy}
              accessibilityLabel={`从队列移除：${row.text}`}
              onPress={() => onRemove(row.id)}
            />
          ) : null}
        </View>
      )}
    </View>
  );
}

/**
 * Honest empty state. The four cases have different answers and the user needs to
 * be able to tell "nothing is queued" from "we cannot see the queue".
 */
function QueueEmpty({ view, online, supported }: { view: SessionQueueView; online: boolean; supported: boolean }) {
  const colors = useCodexColors();
  const title = !online
    ? "未连接"
    : !supported || view.status === "unsupported"
      ? "电脑端不支持"
      : view.status === "unknown"
        ? "队列状态未知"
        : "队列为空";
  return (
    <View style={{ paddingVertical: 26, gap: 8, alignItems: "center" }}>
      <SectionCardMark active={false} />
      <Text style={text(metrics.font.body, { color: colors.text, weight: "500", textAlign: "center" })}>{title}</Text>
      <Text style={text(metrics.font.small, { color: colors.textTertiary, lineHeight: 21, textAlign: "center", maxWidth: 300 })}>
        {!online ? "连接电脑后即可查看排队等待发送的指令。" : queueEmptyExplanation(view)}
      </Text>
    </View>
  );
}

function QueueNotice({ message, error = false }: { message: string; error?: boolean }) {
  const colors = useCodexColors();
  return (
    <Text
      accessibilityRole={error ? "alert" : undefined}
      style={text(metrics.font.small, { color: error ? colors.danger : colors.textSecondary, lineHeight: 21 })}
    >
      {message}
    </Text>
  );
}

/**
 * The small vertical "bars" mark used by the session card rail.
 *
 * Local copy rather than an import of `SessionActivity`'s private `ActivityMark`:
 * that component is not exported, and `SessionActivity.tsx` is not in this
 * feature's write scope. Same geometry and colours, so the two strips stay
 * visually identical.
 */
function SectionCardMark({ active }: { active: boolean }) {
  const colors = useCodexColors();
  return (
    <View style={{ width: 15, height: 15, flexDirection: "row", alignItems: "center", gap: 2 }}>
      {[6, 13, 9].map((height, i) => (
        <View
          key={i}
          style={{
            width: 2,
            height,
            borderRadius: 1,
            backgroundColor: active ? colors.online : colors.textTertiary,
          }}
        />
      ))}
    </View>
  );
}
