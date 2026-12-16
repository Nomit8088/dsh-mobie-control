/**
 * Fake P5 queue node for App tests: `bot/task/*` read paths plus `bot/task/queue/*` with operationId
 * idempotency (replays return the item's current head; submit replays the stored response) and
 * `turn/request-id-conflict` for a reused operationId with different args.
 */
import {
  BOT_CAP_CORE,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_MANAGED_SKILLS,
  BOT_CAP_TASKS,
  BOT_CAP_TASKS_EXECUTE,
  BOT_CAP_TASKS_VIEW,
  BOT_CAP_TASK_QUEUE,
  BOT_CAP_THREADS,
} from "@dsh-mobile/protocol";
import { CMD_1, CMD_2, DIGEST_A, REQ_1, REQ_2, SPACE_1, makeEvidence, makeTaskView } from "./bot-task-harness.mjs";

export const QUEUE_CAPS = [
  BOT_CAP_CORE, BOT_CAP_DSH_DISPATCH, BOT_CAP_MANAGED_SKILLS, BOT_CAP_THREADS,
  BOT_CAP_TASKS, BOT_CAP_TASKS_VIEW, BOT_CAP_TASKS_EXECUTE, BOT_CAP_TASK_QUEUE,
];
export const QUEUE_MARKERS = {
  dshDispatch: true, managedSkillSpaceId: SPACE_1, tasks: true, tasksView: true, tasksExecute: true, taskQueue: true,
};
export const QUEUE_WRITE_METHODS = ["bot/task/queue/stage", "bot/task/queue/edit", "bot/task/queue/withdraw", "bot/task/queue/submit"];

/** Thread history: own sent messages, an assistant reply and one message that is already task evidence. */
export function queueHistory() {
  return [
    { messageId: "m_ctx", role: "user", text: "原始需求：分析日志延迟", createdAt: 1_000 },
    { messageId: "m_bot", role: "assistant", text: "好的，我已派发任务", createdAt: 1_100 },
    { messageId: "m_follow_1", role: "user", text: "顺便检查一下采集端的时钟", createdAt: 1_200 },
    { messageId: "m_follow_2", role: "user", text: "再看看最近一次发布的变更", createdAt: 1_300 },
  ];
}

export function makeQueueItem(extra = {}) {
  const state = extra.state ?? "staged";
  return {
    taskId: "task_1",
    itemId: "qi_1",
    ordinal: 1,
    queueRevision: 1,
    state,
    ...(state === "staged" || state === "claimed" ? { reason: "await-host" } : {}),
    messageId: "m_follow_1",
    taskRevision: 2,
    contextRevision: 1,
    expiresAt: Date.now() + 600_000,
    recordedAt: 1_500,
    ...extra,
  };
}

export function newQueueState(extra = {}) {
  return {
    task: makeTaskView({ state: "completed", expiresAt: Date.now() + 3_600_000, latestCommand: {
      commandId: CMD_1, requestId: REQ_1, kind: "message", revision: 1, phase: "completed",
      sessionId: "sess_1", turnId: "turn_1", sourceSeq: 4, needsVerification: false,
    }, needsVerification: false, verificationReason: undefined, canExecute: true, lastSeq: 4 }),
    commands: null,
    items: [],
    events: [],
    ops: new Map(),
    nextItem: 1,
    /** Next reason applied to staged items on stage/review/list. */
    reason: "await-host",
    override: {},
    hold: null,
    ...extra,
  };
}

function head(state, itemId) {
  return state.items.find(item => item.itemId === itemId) ?? null;
}

function put(state, item) {
  const idx = state.items.findIndex(entry => entry.itemId === item.itemId);
  if (idx >= 0) state.items[idx] = item;
  else state.items.push(item);
  state.items.sort((a, b) => a.ordinal - b.ordinal);
  return item;
}

function argsKey(args) {
  const { operationId: _op, threadId: _thread, ...rest } = args;
  return JSON.stringify(Object.keys(rest).sort().map(key => [key, rest[key]]));
}

export function queueNode(state) {
  return (frame, replyOk, replyErr) => {
    const a = frame.args;
    const override = state.override[frame.method];
    if (override) {
      const handled = override(frame, replyOk, replyErr);
      if (handled !== undefined) return handled;
    }
    if (state.hold?.method === frame.method) {
      const hold = state.hold;
      state.hold = null;
      hold.frame = frame;
      hold.reply = () => queueNode(state)(frame, replyOk, replyErr);
      hold.replyOk = replyOk;
      hold.arrived?.();
      return undefined;
    }
    const now = Date.now();
    switch (frame.method) {
      case "bot/task/list":
        return replyOk({ items: [state.task], syncedAt: 1_500 });
      case "bot/task/get":
        return replyOk({
          task: state.task,
          commands: state.commands ?? (state.task.latestCommand ? [state.task.latestCommand] : []),
          pendingHints: [], files: [], syncedAt: 1_600,
        });
      case "bot/task/events": {
        const events = state.events.filter(event => event.seq > a.afterSeq);
        const nextSeq = Math.max(a.afterSeq, ...state.events.map(event => event.seq));
        return replyOk({ taskId: a.taskId, revision: state.task.revision, events, nextSeq, hasMore: false, resetRequired: false, syncedAt: 1_600 });
      }
      case "bot/task/context/read":
        return replyOk({ items: [makeEvidence("m_ctx")], digest: DIGEST_A, revision: 1, deniedActions: [] });
      case "bot/task/queue/list":
        return replyOk({ taskId: a.taskId, items: state.items, syncedAt: 2_000 });
      case "bot/task/queue/review": {
        const item = head(state, a.itemId);
        if (!item) return replyErr("dsh/target-changed", "gone");
        const next = item.state === "staged" ? put(state, { ...item, reason: state.reason }) : item;
        return replyOk({ item: next, syncedAt: 2_100 });
      }
      case "bot/task/queue/stage":
      case "bot/task/queue/edit":
      case "bot/task/queue/withdraw":
      case "bot/task/queue/submit": {
        const prior = state.ops.get(a.operationId);
        if (prior) {
          if (prior.key !== argsKey(a)) return replyErr("turn/request-id-conflict", "operation reused with other args");
          if (frame.method === "bot/task/queue/submit") return replyOk(prior.response);
          return replyOk({ item: head(state, prior.itemId), syncedAt: 2_200 });
        }
        let item;
        let response;
        if (frame.method === "bot/task/queue/stage") {
          if (a.expectedRevision !== state.task.revision) return replyErr("dsh/target-changed", "task revision");
          if (state.rejectMessage?.(a.messageId)) return replyErr("permission/denied", "formal answer");
          const n = state.nextItem++;
          item = put(state, makeQueueItem({
            itemId: `qi_${n}`, ordinal: n, queueRevision: 1, reason: state.reason, messageId: a.messageId,
            taskRevision: state.task.revision, expiresAt: a.expiresAt, recordedAt: now,
          }));
          response = { item, syncedAt: 2_200 };
        } else {
          const current = head(state, a.itemId);
          if (!current || current.queueRevision !== a.expectedRevision
            || (current.state !== "staged" && !(current.state === "claimed"
              && (frame.method === "bot/task/queue/submit" || frame.method === "bot/task/queue/withdraw")))) {
            return replyErr("dsh/target-changed", "stale");
          }
          if (frame.method === "bot/task/queue/edit") {
            item = put(state, { ...current, queueRevision: current.queueRevision + 1, messageId: a.messageId, recordedAt: now });
            response = { item, syncedAt: 2_200 };
          } else if (frame.method === "bot/task/queue/withdraw") {
            const { reason: _reason, ...rest } = current;
            item = put(state, { ...rest, state: "withdrawn", queueRevision: current.queueRevision + 1, recordedAt: now });
            response = { item, syncedAt: 2_200 };
          } else {
            if (state.declineSubmit) {
              const declined = put(state, { ...current, reason: state.declineSubmit });
              response = { item: declined, syncedAt: 2_200 };
              state.ops.set(a.operationId, { key: argsKey(a), itemId: declined.itemId, response });
              return replyOk(response);
            }
            if (current.reason !== "confirm") return replyErr("dsh/target-changed", "not confirm");
            const { reason: _reason, ...rest } = current;
            item = put(state, { ...rest, state: "submitted", queueRevision: current.queueRevision + 1, commandId: CMD_2, recordedAt: now });
            state.commands = [...(state.commands ?? [state.task.latestCommand]), {
              commandId: CMD_2, requestId: REQ_2, kind: "message", revision: 2, phase: "accepted",
              sessionId: "sess_1", needsVerification: false,
            }];
            response = { item, receipt: { requestId: REQ_2, phase: "accepted", sessionId: "sess_1" }, syncedAt: 2_200 };
          }
        }
        state.ops.set(a.operationId, { key: argsKey(a), itemId: item.itemId, response });
        return replyOk(response);
      }
      default:
        return replyErr("protocol/unknown-method", frame.method);
    }
  };
}

/** One `queue_item_updated` event for an item head. */
export function queueEvent(seq, item) {
  return {
    taskId: item.taskId, seq, kind: "queue_item_updated", source: "system", revision: 2, recordedAt: 1_000 + seq,
    summary: "暂存项已更新", itemId: item.itemId, ordinal: item.ordinal, queueRevision: item.queueRevision, queueState: item.state,
  };
}
