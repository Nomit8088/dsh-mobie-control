import { BOT_REPLY_ACTION_TTL_MS, type BotActionListResult, type BotPrivateTopic, type BotWireAction } from "@dsh-mobile/protocol";
import type { BotConnectionHandle } from "../transport/bot-connection.ts";

/** A display belongs to one socket and topic. No action ID goes into history or the recovery journal. */
export class ReplyActions {
  private generation = 0;
  private display?: { conn: BotConnectionHandle; topic: BotPrivateTopic };
  private deadline = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private readonly listeners = new Set<() => void>();
  private items: readonly BotWireAction[] = [];
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  readonly get = () => this.items;

  clear(retire = false) {
    const old = this.display;
    this.display = undefined;
    clearTimeout(this.timer);
    if (this.items.length) {
      this.items = [];
      for (const notify of this.listeners) notify();
    }
    if (retire && old?.conn.isOpen()) {
      void old.conn.rpc("bot/action/list", { schemaVersion: 1, ...old.topic, sourceMessageId: "retire",
        displayGeneration: ++this.generation }).catch(() => {});
    }
  }

  async load(conn: BotConnectionHandle, topic: BotPrivateTopic, now: () => number,
    current: () => boolean, visible: (item: BotWireAction) => boolean) {
    this.clear();
    const display = this.display = { conn, topic };
    const start = now();
    const result = await conn.rpc("bot/action/list", { schemaVersion: 1, ...topic,
      displayGeneration: ++this.generation }) as BotActionListResult;
    if (display !== this.display || !current()) return;
    const items = result.items.filter(visible);
    if (!items.length) return;
    // Count time in transit against the lifetime, even if the handset clock is behind.
    this.deadline = Math.min(conn.context.leaseExpiresAt, conn.context.policyExpiresAt,
      start + BOT_REPLY_ACTION_TTL_MS, ...items.map(item => start + item.expiresAt - result.serverTime));
    const remaining = this.deadline - now();
    if (remaining <= 0) return;
    this.timer = setTimeout(() => this.clear(), remaining);
    this.items = items;
    for (const notify of this.listeners) notify();
  }

  valid(item: BotWireAction, now: number) {
    return now < this.deadline && this.items.includes(item);
  }
}
