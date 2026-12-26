import { createHash, randomUUID } from "node:crypto";
import type { ElementHandle, Page } from "playwright-core";
import { parseMacBrowserEvidence, type MacBrowserAction } from "@dsh-mobile/protocol";
import { isIssueList, sensitive, type IssueReview } from "./browser-review.ts";
import { browserUrl } from "./browser-egress.ts";
import { invalid } from "./browser-files.ts";
import type { KeyboardActionParams, MouseActionParams } from "./types.ts";

export interface Tab {
  id: string;
  thread?: string;
  page: Page;
  refs: Map<string, { handle: ElementHandle; digest?: string }>;
  revision: number;
  pending?: { hash: string; until: number; token?: string };
}
export function invalidate(tab: Tab) {
  for (const { handle } of tab.refs.values()) void handle.dispose().catch(() => {});
  tab.refs.clear();
  tab.revision++;
  tab.pending = undefined;
}

export async function describe(handle: ElementHandle, inspectControl = false) {
  return handle.evaluate((el, inspect) => {
    if (!(el instanceof Element) || !el.isConnected) throw new Error("Element detached");
    const tag = el.tagName.toLowerCase();
    const name = el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("title")
      || (el as HTMLElement).innerText || el.getAttribute("name") || "";
    const href = tag === "a" ? (el as HTMLAnchorElement).href : "";
    const html = inspect && ["a", "button", "select"].includes(tag) ? el.outerHTML : "";
    const markup = html && html.length <= 4096 ? html + (tag === "select" ? (el as HTMLSelectElement).selectedIndex : "") : undefined;
    return { markup, tag, role: el.getAttribute("role"), type: el.getAttribute("type"), name: name.trim().slice(0, 200),
      href: href.slice(0, 4096), download: el.hasAttribute("download"), form: Boolean(el.closest("form")),
      sensitive: Boolean(el.closest('[type=password],[autocomplete=one-time-code],[autocomplete^=cc-]')) };
  }, inspectControl);
}

export const controlDigest = (markup?: string) => markup ? createHash("sha256").update(markup).digest("hex") : undefined;

export async function snapshot(tab: Tab, nextId: () => string, signal: AbortSignal) {
  invalidate(tab);
  const page = tab.page;
  // Bound the number of retained nodes even on pages with thousands of links.
  // Upload controls often hide the native input behind a styled label.
  const controls = page.locator('a[href]:visible,button:visible,input:not([type=hidden]):visible,input[type=file],select:visible,textarea:visible,[role=button]:visible,[role=link]:visible,[contenteditable=true]:visible,[tabindex="0"]:visible');
  const revision = tab.revision;
  const inspectControl = isIssueList(page.url());
  const count = Math.min(100, await controls.count());
  const elements = [];
  for (let i = 0; i < count; i++) {
    signal.throwIfAborted();
    if (revision !== tab.revision) invalid("Page changed during snapshot");
    const handle = await controls.nth(i).elementHandle({ timeout: 500, signal }).catch(() => null);
    if (!handle) break;
    const details = await describe(handle, inspectControl).catch(() => null);
    if (!details) { void handle.dispose().catch(() => {}); continue; }
    const ref = nextId();
    const { markup, ...summary } = details;
    tab.refs.set(ref, { handle, digest: controlDigest(markup) });
    elements.push({ ref, ...summary });
  }
  const text = await page.evaluate(() => document.body?.innerText.slice(0, 12_000) ?? "");
  return { text, elements };
}

export function approvalReason(input: MacBrowserAction, element: Awaited<ReturnType<typeof describe>> | undefined, autoDownload: boolean) {
  switch (input.action) {
    case "upload": return "Upload a local file to this page";
    case "download": return autoDownload ? undefined : "Save a file in the Bot downloads folder";
    case "click":
      if (element?.tag === "a" && !element.form && !element.download && !element.role && browserUrl(element.href)
          && !sensitive.test(element.name + " " + element.href)) return;
      return "Click may submit data or change website state";
    case "press": if (["Enter", "Space"].includes(input.key ?? "")) return "Key may activate a control"; break;
    case "select": return "Selection may change website state";
    case "type": case "fill":
      if (!element || element.sensitive || !["input", "textarea"].includes(element.tag) || element.form && sensitive.test(element.name)) {
        return "Enter data into a sensitive or unrecognized field";
      }
  }
}

export function authorize(tab: Tab, input: MacBrowserAction, reason: string | undefined, target: unknown, issue?: IssueReview) {
  if (input.approvalToken !== undefined && !input.approved) invalid("Browser approval required");
  if (!reason && !input.approved) return;
  const params = Object.entries(input).filter(([key, value]) => !["approved", "approvalToken"].includes(key) && value !== undefined).sort(([a], [b]) => a.localeCompare(b));
  const hash = createHash("sha256").update(JSON.stringify([params, tab.id, tab.thread, tab.revision, tab.page.url(), target, issue])).digest("hex");
  if (!input.approved) {
    const until = Date.now() + 5 * 60_000;
    tab.pending = { hash, until };
    if (issue) {
      const { href, ...scope } = issue;
      const evidence = parseMacBrowserEvidence({ ...scope, token: randomUUID(), tabId: tab.id, targetHash: hash, expiresAt: until });
      if (evidence) {
        tab.pending.token = evidence.token;
        return { approvalRequired: true, reason, evidence };
      }
    }
    return { approvalRequired: true, reason };
  }
  const pending = tab.pending;
  tab.pending = undefined;
  if (!pending || pending.hash !== hash || Date.now() >= pending.until
      || (input.approvalToken !== undefined && (!issue || pending.token !== input.approvalToken))) {
    invalid("Browser approval expired or target changed");
  }
}

export const pageKeys = new Set(["Enter", "Tab", "Escape", "Backspace", "Delete", "Space", "Home", "End", "PageUp", "PageDown", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);
export function point(page: Page, x?: number, y?: number) {
  const view = page.viewportSize();
  if (!view || x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y)
    || x < 0 || y < 0 || x >= view.width || y >= view.height) invalid("Outside browser viewport");
  return [x, y] as const;
}
export async function sendMouse(page: Page, input: MouseActionParams) {
  const [x, y] = point(page, input.x, input.y);
  const mouse = page.mouse;
  switch (input.action) {
    case "move": return mouse.move(x, y);
    case "drag": {
      const [toX, toY] = point(page, input.toX, input.toY);
      await mouse.move(x, y);
      await mouse.down();
      try { await mouse.move(toX, toY, { steps: 8 }); } finally { await mouse.up(); }
      return;
    }
    case "scroll": await mouse.move(x, y); return mouse.wheel(input.deltaX ?? 0, input.deltaY ?? 0);
    default: return mouse.click(x, y, { button: input.action === "right_click" ? "right" : input.button,
      clickCount: input.action === "double_click" ? 2 : 1 });
  }
}
const keys = new Map(Object.entries({ cmd: "Meta", command: "Meta", meta: "Meta", ctrl: "Control", control: "Control",
  shift: "Shift", option: "Alt", alt: "Alt", return: "Enter", esc: "Escape", left: "ArrowLeft", right: "ArrowRight",
  up: "ArrowUp", down: "ArrowDown", ...Object.fromEntries([...pageKeys].map(k => [k.toLowerCase(), k])) }));
export async function sendKeyboard(page: Page, input: KeyboardActionParams) {
  const keyboard = page.keyboard;
  if (input.action === "type" && input.text !== undefined && input.text.length <= 16_384) return keyboard.insertText(input.text);
  const raw = input.key ?? "";
  const key = keys.get(raw.toLowerCase()) ?? (raw.length === 1 ? raw : invalid("Invalid browser key"));
  // Never latch command/control across takeover sessions or invoke native clipboard shortcuts.
  if (["Control", "Meta", "Alt", "Shift"].includes(key)) invalid("Use a scoped hotkey");
  if (input.action === "key_down") return keyboard.down(key);
  if (input.action === "key_up") return keyboard.up(key);
  const modifiers = (input.modifiers ?? []).map(k => keys.get(k.toLowerCase()) ?? invalid("Invalid modifier"));
  if (modifiers.some(m => !["Control", "Meta", "Alt", "Shift"].includes(m))
      || (modifiers.some(m => m === "Meta" || m === "Control") && /^[cxv]$/i.test(key))
      || (modifiers.includes("Shift") && key === "Delete")) invalid("Unsupported browser shortcut");
  await keyboard.press([...modifiers, key].join("+"));
}
