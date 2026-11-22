import type { RawSessionEvent } from "@dsh-mobile/protocol";

import { createChatReducer } from "./reducer.ts";

export const DEMO_PROMPT = "生成一份巡检报告";
export const DEMO_FILE_NAME = "巡检报告.md";
export const DEMO_APPROVAL_TOOL = "present";

const SESSION_ID = "offline-demo";
const REPORT_TITLE = "## 巡检报告\n\n";
const REPORT_BODY = "| 检查项 | 结果 |\n| --- | --- |\n| 服务状态 | 正常 |\n| 磁盘空间 | 充足 |\n\n**后续事项**\n\n- 下次巡检时复核磁盘空间。\n- 以上结果来自内置样例。";
const REJECTED_BODY = "已拒绝生成交付物。巡检摘要仍可在这里查看。\n\n" + REPORT_BODY;
export const DEMO_FILE_MARKDOWN = REPORT_TITLE + REPORT_BODY;

type DemoPhase = "idle" | "thinking" | "requesting" | "approval" | "reporting";
type ApprovalDecision = "allowed-once" | "rejected";

/** Generates protocol-shaped events from bundled data. All state belongs to one demo visit. */
export function createChatDemo(now = Date.now) {
  const reducer = createChatReducer(SESSION_ID);
  reducer.applySnapshot({ cursor: 0, records: [], hasMore: false, projections: {} }, SESSION_ID);
  let phase: DemoPhase = "idle";
  let seq = 0;
  let turn = 1;
  let revision = 0;
  let chunkIndex = 0;
  let decision: ApprovalDecision = "rejected";

  function emit(type: string, data: unknown, surfaceOp?: RawSessionEvent["surfaceOp"]) {
    reducer.applyEvent({ type, data, seq: ++seq, time: now(), ...(surfaceOp ? { surfaceOp } : {}) });
  }
  function emitUser(prompt: string) {
    emit("user/message", { role: "user", id: `demo-user-${turn}`, source: { kind: "user" },
      content: [{ type: "text", text: prompt }] }, "append");
    emit("turn/start", { turn });
    emit("step/start", { turn, step: 1 });
  }
  function emitAnswer(answer: string) {
    emit("assistant/message", { turn, step: 1, message: { role: "assistant", id: `demo-answer-${turn}`,
      content: [{ type: "text", text: answer }] } }, "append");
  }
  function emitTool(callId: string, name: string, args: Record<string, string>) {
    emit("tool/call", { turn, step: 1, callId, name, arguments: JSON.stringify(args) });
  }
  function emitToolResult(callId: string, output: string, isError = false) {
    emit("tool/result", { turn, step: 1, message: { role: "tool", id: `${callId}-result`, toolCallId: callId,
      content: [{ type: "text", text: output }], source: { kind: "tool", callId }, isError } });
  }
  function finishTurn() {
    emit("step/end", { turn, step: 1 });
    emit("turn/end", { turn, status: "completed" });
  }
  function emitChunk(type: "reasoning-delta" | "text-delta", text: string) {
    reducer.applyAssistant({ type: "chunk", attemptId: `demo-attempt-${turn}`, revision: ++revision,
      index: chunkIndex++, time: now(), chunk: { type, index: type === "reasoning-delta" ? 0 : 1, text } });
  }
  const pendingCallId = () => `demo-present-${turn}`;

  emitUser("看看巡检样例");
  emitTool("demo-read", "read", { file: "巡检样例" });
  emitToolResult("demo-read", "服务正常，剩余磁盘空间 68%。");
  emitTool("demo-search", "search", { query: "告警" });
  emitToolResult("demo-search", "样例中未发现告警。");
  emitAnswer("### 巡检摘要\n\n- 服务运行正常。\n- 磁盘剩余 **68%**。\n\n发送演示消息，体验实时思考、审批和报告预览。");
  finishTurn();

  return {
    getSnapshot: () => ({ chat: reducer.getState(), phase }),
    send(prompt: string) {
      const message = prompt.trim();
      if (phase !== "idle" || !message) return false;
      turn += 1;
      chunkIndex = 0;
      phase = "thinking";
      emitUser(message);
      reducer.applyAssistant({ type: "start", attemptId: `demo-attempt-${turn}`, revision: ++revision,
        startedAfterSeq: seq, turn, step: 1 });
      emitChunk("reasoning-delta", "先从巡检样例提取服务和磁盘状态。\n\n");
      return true;
    },
    advance() {
      if (phase === "thinking") {
        emitChunk("reasoning-delta", "再整理成表格，并请求批准生成示例报告。");
        phase = "requesting";
      } else if (phase === "requesting") {
        emitTool(pendingCallId(), DEMO_APPROVAL_TOOL, { file: DEMO_FILE_NAME });
        phase = "approval";
      } else if (phase === "reporting") {
        const allowed = decision === "allowed-once";
        const body = allowed ? REPORT_BODY : REJECTED_BODY;
        emitChunk("text-delta", body);
        reducer.applyAssistant({ type: "end", attemptId: `demo-attempt-${turn}`, revision: ++revision,
          index: chunkIndex, outcome: { kind: "committed", eventType: "assistant/message", seq: seq + 1 } });
        emitAnswer(REPORT_TITLE + body);
        if (allowed) {
          emit("deliverables/presented", { turn, callId: pendingCallId(), files: [{ path: DEMO_FILE_NAME, description: "示例巡检报告" }] });
        }
        finishTurn();
        phase = "idle";
      }
    },
    respond(value: ApprovalDecision) {
      if (phase !== "approval") return;
      decision = value;
      emitToolResult(pendingCallId(), value === "allowed-once" ? "已准备内置示例报告。" : "已拒绝生成报告。", value === "rejected");
      emitChunk("text-delta", REPORT_TITLE);
      phase = "reporting";
    },
  };
}
