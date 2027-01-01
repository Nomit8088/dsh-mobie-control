import type { BotWorkView } from "@dsh-mobile/protocol";

export type WorkDisplay = {
  personal?: boolean;
  source?: string;
  options?: readonly string[];
  view?: BotWorkView;
  message?: string;
};

/** The caller checks page, connection and edit revision, including edits back to the same text. */
export function workDraftGuard(text: string, isCurrent: () => boolean) {
  let draft: string | undefined = text;
  const clear = () => { draft = undefined; };
  const pending = () => {
    if (draft !== undefined && !isCurrent()) clear();
    return draft !== undefined;
  };
  const take = () => {
    if (!pending()) return;
    const original = draft;
    clear();
    return original;
  };
  return { pending, clear, take };
}

const checking = "正在核对工作进展…";
export type WorkTimer = (fn: () => void, delay: number) => () => void;
export const workTimer: WorkTimer = (fn, delay) => {
  const timer = setTimeout(fn, delay);
  return () => clearTimeout(timer);
};

/** One lookup, one temporary display. The connection validates each full snapshot before delivery. */
export class WorkProgress {
  private readonly publish: (state: WorkDisplay | null) => void;
  private readonly isCurrent: () => boolean;
  private readonly source?: string;
  private readonly cancelHint: () => void;
  private readonly cancelReveal: () => void;
  private partial?: BotWorkView;
  private slow = false;
  private closed = false;
  private cleared = false;

  constructor(publish: (state: WorkDisplay | null) => void, isCurrent: () => boolean, source?: string,
    schedule = workTimer, indicate = true) {
    this.publish = publish;
    this.isCurrent = isCurrent;
    this.source = source;
    this.cancelHint = schedule(() => {
      if (this.live() && (indicate || this.partial)) publish({ source, message: checking });
    }, 2_500);
    this.cancelReveal = schedule(() => {
      if (!this.live()) return;
      this.slow = true;
      this.showPartial();
    }, 5_000);
  }

  private live() {
    if (!this.closed && !this.isCurrent()) this.stop();
    return !this.closed;
  }

  private stop() {
    this.closed = true;
    this.cancelHint();
    this.cancelReveal();
    this.partial = undefined;
  }

  private showPartial() {
    if (!this.partial) return;
    if (this.partial.outcome === "found") {
      this.publish({ source: this.source, view: this.partial, message: "先看已查到的内容，其余还在核对…" });
    } else this.publish({ message: checking });
  }

  update(view: BotWorkView) {
    if (!this.live()) return;
    if (view.phase === "partial") {
      this.partial = view;
      if (this.slow) this.showPartial();
      return;
    }
    this.stop();
    this.publish({ source: this.source, view });
  }

  fail(reason: "offline" | "timeout" | "unavailable") {
    if (!this.live()) return;
    const view = reason === "timeout" && this.partial?.outcome === "found" ? this.partial : undefined;
    this.stop();
    if (view) this.publish({ source: this.source, view, message: "核对超时，只显示已查到的内容。" });
    else this.publish({ message: reason === "offline" ? "来源离线，暂时无法核实。"
      : reason === "timeout" ? "核对超时，请稍后再查。" : "暂时无法核实，请回原入口查看。" });
  }

  clear() {
    if (this.cleared) return;
    this.cleared = true;
    this.stop();
    this.publish(null);
  }
}
