import type { BotDshDispatchReceipt, PersonalAction, PersonalRequest, PersonalTarget, PersonalView } from "@dsh-mobile/protocol";
import type { BotChatMessage } from "./bot-store.ts";

/** Receipts are navigation hints. The node checks the current host grant on each request. */
export function personalTargets(messages: readonly BotChatMessage[]): BotDshDispatchReceipt[] {
  const targets = new Map<string, BotDshDispatchReceipt>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const receipt of message.dshDispatches ?? []) {
      const key = JSON.stringify([receipt.hostId, receipt.sessionId]);
      targets.delete(key);
      targets.set(key, receipt);
    }
  }
  return Array.from(targets.values()).reverse();
}

export type PersonalChange = Exclude<PersonalAction, { action: "enqueue" }> | { action: "enqueue"; text: string };
export interface QueueSnapshot {
  view: PersonalView | null;
  busy: boolean;
  notice: string;
  uncertain?: readonly { id: string; text: string }[];
}

export function allowsChange(view: PersonalView, action: PersonalChange): boolean {
  if ("text" in action && (!action.text.trim() || action.text.length > 16000 || /[\0\p{Cs}]/u.test(action.text))) return false;
  switch (action.action) {
    case "list": return true;
    case "enqueue": return true;
    case "edit": case "remove": return view.items.some(i => i.id === action.id && i.state === "waiting");
    case "stop": return view.state === "running";
    case "clear": return view.items.some(i => i.state === "waiting");
    case "pause": return !view.paused;
    case "resume": return view.paused && view.state !== "unknown" && view.state !== "conflict"
      && !view.items.some(i => i.state === "unknown");
  }
}

/** Scoped to one foreground connection and one host/session pair. No offline command replay. */
export class PersonalQueue {
  private snapshot: QueueSnapshot = { view: null, busy: false, notice: "正在同步会话…" };
  private generation = 0;
  private reading = false;
  private readonly controller = new AbortController();
  private revision = -1;

  private readonly target: PersonalTarget;
  private readonly request: (input: PersonalRequest, signal: AbortSignal) => Promise<PersonalView>;
  private readonly newId: () => Promise<string>;
  private readonly notify: (value: QueueSnapshot) => void;

  constructor(target: PersonalTarget, request: PersonalQueue["request"], newId: PersonalQueue["newId"], notify: PersonalQueue["notify"]) {
    this.target = target;
    this.request = request;
    this.newId = newId;
    this.notify = notify;
  }

  close() {
    this.generation++;
    this.controller.abort();
  }

  private update(snapshot: QueueSnapshot) {
    this.snapshot = snapshot;
    this.notify(snapshot);
  }

  async run(change: PersonalChange, expected?: number): Promise<boolean> {
    const { signal } = this.controller;
    const { view, busy, uncertain } = this.snapshot;
    const read = change.action === "list";
    if (signal.aborted || busy || (read && this.reading)) return false;
    if (!read && !view) return false;
    if (!read && view && (change.action !== "enqueue" && expected !== view.revision || !allowsChange(view, change))) {
      this.update({ ...this.snapshot, notice: "会话或队列已变化，未执行操作。请重新核对。" });
      return false;
    }
    const generation = ++this.generation;
    this.reading = read;
    const { hostId, sessionId } = this.target;
    let pending = uncertain ?? [];
    let sending: { id: string; text: string } | undefined;
    if (!read) this.update({ ...this.snapshot, busy: true });
    try {
      const action = change.action === "enqueue" ? { ...change, id: await this.newId() } : change;
      if (signal.aborted) return false;
      const target = { hostId, sessionId };
      // A stale stop confirmation must not be reused after a change of session activity.
      if (action.action === "stop") {
        const fresh = await this.request({ ...target, action: "list" }, signal);
        if (signal.aborted) return false;
        if (fresh.revision < this.revision) throw new Error("stale result");
        if (fresh.revision !== expected || fresh.state !== "running") {
          this.revision = fresh.revision;
          this.update({ ...this.snapshot, view: fresh, busy: false, notice: "会话已变化，未发送停止请求。请重新核对。" });
          return false;
        }
      }
      if (action.action === "enqueue") sending = { id: action.id, text: action.text };
      const result = await this.request({ ...target, ...action,
        ...(read || action.action === "enqueue" ? {} : { revision: expected }) }, signal);
      if (generation !== this.generation) return false;
      if (result.revision < this.revision) throw new Error("stale result");
      this.revision = result.revision;
      pending = pending.filter(message => !result.items.some(i => i.id === message.id && i.text === message.text));
      this.update({ view: result, busy: false, uncertain: pending,
        notice: pending.length ? "有入队结果待核对。请查看原会话，勿重复发送。" : "" });
      return true;
    } catch {
      if (generation === this.generation) this.update({ view: null, busy: false,
        notice: read ? "无法同步，请检查电脑授权和连接。" : change.action === "enqueue" && !sending
          ? "未能准备消息，未发送。请刷新后重试。" : "操作结果待核对。请刷新并查看原会话，勿重复操作。",
        uncertain: sending ? [...pending, sending] : pending });
      return false;
    } finally {
      if (generation === this.generation) this.reading = false;
    }
  }
}
