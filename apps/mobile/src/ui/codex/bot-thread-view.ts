/** Pure view helpers for the Bot chat topic capsule and the topic-switch suggestion (no React Native imports). */
import type { BotThreadSuggestion, BotThreadSummary } from "@dsh-mobile/protocol";

export const MAIN_THREAD_FALLBACK_TITLE = "默认主话题";

export interface BotThreadCapsuleView {
  readonly label: string;
  readonly accessibilityLabel: string;
  /** Only the main thread exists and it is current: show the icon without a title. */
  readonly iconOnly: boolean;
}

export function botThreadCapsuleView(
  threads: readonly Pick<BotThreadSummary, "threadId" | "title" | "isMain">[],
  activeThreadId: string | null | undefined,
): BotThreadCapsuleView {
  const active = threads.find(t => t.threadId === activeThreadId) ?? threads.find(t => t.isMain) ?? null;
  const onMain = !active || active.isMain;
  const onlyMain = onMain && !threads.some(t => !t.isMain);
  const label = active?.title.trim() || MAIN_THREAD_FALLBACK_TITLE;
  return {
    label,
    iconOnly: onlyMain,
    accessibilityLabel: onlyMain
      ? "话题，当前为主话题，点按新建话题或清空上下文"
      : `话题，当前话题 ${label}，共 ${threads.length} 个，点按切换、新建或清空上下文`,
  };
}

export interface BotThreadSuggestionMessage {
  readonly messageId: string;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly threadSuggestion?: BotThreadSuggestion | undefined;
}

export interface BotThreadSuggestionTarget {
  readonly messageId: string;
  readonly title: string;
  readonly label: string;
  /** The user message that triggered the suggestion, without attachment placeholders. */
  readonly triggerText: string;
}

const PLACEHOLDER_LINE_RE = /^\s*\[(?:附件|Attachment:)[^\]\n]*\]\s*$/u;

function promptText(text: string): string {
  return text.split("\n").filter(line => !PLACEHOLDER_LINE_RE.test(line)).join("\n").trim();
}

/**
 * Returns the suggestion to show under the latest message when that message is an assistant reply carrying
 * `threadSuggestion`. `hidden` covers offline read-only, revoked, disconnected and streaming states.
 */
export function botThreadSuggestionTarget(
  messages: readonly BotThreadSuggestionMessage[],
  options: { readonly hidden: boolean; readonly dismissed: ReadonlySet<string> },
): BotThreadSuggestionTarget | null {
  if (options.hidden) return null;
  const last = messages[messages.length - 1];
  if (!last || last.role !== "assistant" || !last.threadSuggestion || options.dismissed.has(last.messageId)) return null;
  let triggerText = "";
  for (let i = messages.length - 2; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role === "user") {
      triggerText = promptText(message.text);
      break;
    }
  }
  const title = last.threadSuggestion.title;
  return { messageId: last.messageId, title, label: `另开话题「${title}」继续`, triggerText };
}
