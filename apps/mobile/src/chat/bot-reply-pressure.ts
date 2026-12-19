// 只供测试及独立 Release 入口使用。所有数据均为合成内容。
export const pressureCases = ["history", "text", "code", "table"] as const;
type PressureCase = typeof pressureCases[number];
const frames = 30 * 60;

export function makePressureCase(name: PressureCase, visit = 1) {
  const scope = `pressure/${name}/${visit}`;
  const history = Array.from({ length: name === "history" ? 1000 : 0 }, (_, i) => ({
    scope, messageId: `history-${i}`, sourceRevision: 1,
    text: `第 ${i + 1} 条历史。\n\n**记录** ${i + 1} 已归档。`,
  }));
  let text: string;
  switch (name) {
    case "history":
      text = "持续更新记录。\n\n".repeat(300);
      break;
    case "text":
      // 每段 340 个汉字或全角标点、两个 ASCII 数字和两个换行，共 1024 UTF-8 字节。
      text = Array.from({ length: 100 }, (_, i) => `${String(i).padStart(2, "0")}${"这是合成的长文样本。".repeat(34)}\n\n`).join("");
      break;
    case "code":
      text = ["```js", ...Array.from({ length: 2000 }, (_, i) => `const value${i} = ${i};`), "```"].join("\n");
      break;
    case "table":
      text = ["|序号|记录|状态|", "|---:|---|---|", ...Array.from({ length: 500 }, (_, i) =>
        `|${i + 1}|${i === 499 ? "长内容".repeat(40) : `样本 ${i + 1}`}|已完成|`)].join("\n");
      break;
  }
  return { history, reply: { scope, turnId: "pressure-turn", text, sourceRevision: frames + 1 } };
}

type PressureReply = ReturnType<typeof makePressureCase>["reply"];
type Clock = { now(): number; wait(ms: number): Promise<void> | void };

export async function replayPressure(
  reply: PressureReply,
  emit: (source: PressureReply, delta: "append" | "final") => void,
  clock: Clock = { now: () => performance.now(), wait: ms => new Promise<void>(resolve => setTimeout(resolve, ms)) },
  signal?: AbortSignal,
) {
  const start = clock.now();
  for (let i = 1; i <= frames; i++) {
    const remaining = start + Math.round(i * 1000 / 30) - clock.now();
    if (remaining > 0) await clock.wait(remaining);
    if (signal?.aborted) return;
    emit({ ...reply, sourceRevision: i, text: reply.text.slice(0, Math.floor(i * reply.text.length / frames)) }, "append");
  }
  if (!signal?.aborted) emit(reply, "final");
}
