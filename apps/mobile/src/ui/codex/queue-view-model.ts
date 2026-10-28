/**
 * Presentation-only projection of the queue view (protocol §5.13).
 *
 * Kept separate from the component and free of React/react-native imports so the
 * copy and the "never claim a queue we cannot see" rules can be unit tested
 * under `node --test` (RN component trees are not testable in Node).
 *
 * The three-state {@link SessionQueueView} is the input, so several functions
 * here are total over just two states (`ready` / `unknown` / `unsupported`);
 * nothing in this module ever invents a row.
 */
import type { QueueTarget, QueuedMessageView, SessionQueueView } from "../../chat/queue.ts";
import { queueStripSummary, queueTargetLabel } from "../../chat/queue.ts";

export { queueStripSummary, queueTargetLabel };
export type { QueueTarget, QueuedMessageView, SessionQueueView };

/** One rendered row in the sheet. */
export interface QueueRowView {
  id: string;
  text: string;
  /** Short badge text, e.g. "下一步执行". */
  targetLabel: string;
  target: QueueTarget;
  /**
   * True for a row the phone is still waiting to see confirmed by the host. It is
   * rendered dimmed with an explicit "等待确认" note instead of pretending to be a
   * durable entry, and it can never be removed or steered (no host identity yet).
   */
  pending: boolean;
  /** Remove is offered only for a durable row on a host that can mutate queues. */
  canRemove: boolean;
  /** Editing replaces all content, so only confirmed text-only items qualify. */
  canEdit: boolean;
  /**
   * Steer needs the queue capability AND a live turn AND a `next-turn` item: the
   * host refuses `next-step` and idle sessions with `session/steer-unavailable`.
   */
  canSteer: boolean;
}

/**
 * Whether the strip should render at all.
 *
 * `unsupported` still renders (with honest copy) because a user who expects a
 * queue needs to know why there is none — hiding it would look like the feature
 * silently failed. It is hidden only before any projection has been read, when
 * the phone genuinely knows nothing yet.
 */
export function shouldShowQueueStrip(view: SessionQueueView | undefined, online: boolean): boolean {
  if (!online) return true;
  return view !== undefined;
}

/**
 * Build the sheet rows.
 *
 * `busy` = a live turn is running. Steer is only offered then, and never for a
 * `next-step` row, mirroring the host's own admissibility rule so the phone does
 * not display an action that is guaranteed to be refused.
 */
export function queueRows(
  view: SessionQueueView,
  pending: readonly QueuedMessageView[],
  options: { canMutate: boolean; busy: boolean; busyItemId: string | null },
): QueueRowView[] {
  const durable = view.status === "ready" ? view.items : [];
  const rows: QueueRowView[] = durable.map((item) => ({
    id: item.id,
    text: item.text,
    target: item.target,
    targetLabel: queueTargetLabel(item.target),
    pending: false,
    canRemove: options.canMutate && options.busyItemId === null,
    canEdit: options.canMutate && item.textOnly === true && options.busyItemId === null,
    canSteer: options.canMutate && options.busy && item.target === "next-turn" && options.busyItemId === null,
  }));
  for (const row of pending) {
    // A pending row that the durable list already covers is not rendered twice.
    if (durable.some((item) => item.rpcId !== undefined && item.rpcId === row.rpcId)) continue;
    rows.push({
      id: row.id,
      text: row.text,
      target: row.target,
      targetLabel: queueTargetLabel(row.target),
      pending: true,
      canRemove: false,
      canEdit: false,
      canSteer: false,
    });
  }
  return rows;
}

/**
 * Number shown on the right of the strip.
 *
 * Returns `undefined` when there is no honest number to show: an unreadable queue
 * must not render "0". Pending rows are added so an accepted send is visible
 * immediately even before the projection confirms it.
 */
export function queueStripCount(view: SessionQueueView, pendingCount: number): number | undefined {
  if (view.status !== "ready") return pendingCount > 0 ? pendingCount : undefined;
  return view.items.length + pendingCount;
}

/** Short badge for the live turn state, used by the sheet header. */
export function queueBusyLabel(busy: boolean): string {
  return busy ? "正在生成 · 新指令会先排队" : "空闲 · 发送后立即开始";
}

/**
 * Copy for the "you can still choose how to send" hint under the composer-facing
 * strip. Only meaningful while a turn is running, which is exactly when the
 * queue can be non-empty.
 */
export function queueSendModeHint(busy: boolean, canSteer: boolean): string | undefined {
  if (!busy) return undefined;
  return canSteer
    ? "生成中：默认排队，长按发送可立即打断并引导"
    : "生成中：发送的指令会排队，等待当前回合结束";
}
