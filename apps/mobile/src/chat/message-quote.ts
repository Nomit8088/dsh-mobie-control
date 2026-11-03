import type { ChatItem } from "../contracts/chat.ts";

export type TextMessage = Extract<ChatItem, { kind: "user" | "assistant" }>;
/** Project only own data fields; no raw event, tool arguments or transient stream is accepted. */
export function messageText(item: ChatItem): Pick<TextMessage, "kind" | "text" | "truncated"> | null {
  const field = (key: string): unknown => {
    if (item === null || typeof item !== "object") return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(item, key);
    return descriptor && "value" in descriptor ? descriptor.value : undefined;
  };
  const kind = field("kind"), text = field("text");
  if ((kind !== "user" && kind !== "assistant") || typeof text !== "string" || !text.trim()) return null;
  return { kind, text, truncated: field("truncated") === true };
}

/** Whole persistent text message as Markdown quote. Blank lines remain inside the quotation. */
export function messageQuote(item: ChatItem): string | null {
  const message = messageText(item);
  if (!message) return null;
  const label = message.kind === "user" ? "用户" : "助手";
  const lines = message.text.replace(/\r\n?/g, "\n").split("\n").map(line => `> ${line}`).join("\n");
  return `> ${label}${message.truncated ? "（已加载正文已截断）" : ""}\n>\n${lines}\n\n`;
}

/** Keeps the current draft and returns null for rows that cannot be quoted. */
export function appendMessageQuote(draft: string, item: ChatItem): string | null {
  const quote = messageQuote(item);
  if (quote === null) return null;
  return `${draft}${draft && !draft.endsWith("\n\n") ? (draft.endsWith("\n") ? "\n" : "\n\n") : ""}${quote}`;
}
