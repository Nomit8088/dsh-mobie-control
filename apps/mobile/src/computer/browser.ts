// Only the negotiated P2P viewer exchanges this data. Never cache tab or download metadata.
export function isChromeTool(name?: string) {
  return name === "bot_computer_browser" || name === "bot_computer_browser_confirm";
}

export type WatchSource = "desktop" | "browser";
export type BrowserInput =
  | { action: "status" | "back" | "forward" | "reload" | "restart" | "clear" | "new_tab" }
  | { action: "open"; url: string }
  | { action: "switch_tab" | "close_tab"; tabId: string }
  | { action: "settings"; autoDownload: boolean; idleMinutes: number };

export interface BrowserStatus {
  tabs: { id: string; title: string; url: string }[];
  activeTabId: string | null;
  downloads: string[];
  autoDownload: boolean;
  idleMinutes: number;
}

function validId(id: unknown): id is string {
  return typeof id === "string" && id.length > 0 && id.length <= 128;
}

function validIdle(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 120;
}

export function parseBrowserStatus(value: unknown): BrowserStatus | null {
  if (!value || typeof value !== "object") return null;
  const { tabs, activeTabId, downloads, autoDownload, idleMinutes } = value as Partial<BrowserStatus>;
  if (!Array.isArray(tabs) || tabs.length > 32 || !Array.isArray(downloads) || downloads.length > 50 ||
      !downloads.every(item => typeof item === "string" && item.length <= 255) ||
      typeof autoDownload !== "boolean" || !validIdle(idleMinutes) ||
      (activeTabId !== null && !validId(activeTabId))) return null;
  const sanitized: BrowserStatus["tabs"] = [];
  for (const tab of tabs) {
    if (!tab || !validId(tab.id) || typeof tab.title !== "string" || tab.title.length > 512 ||
        typeof tab.url !== "string" || tab.url.length > 4096 || sanitized.some(t => t.id === tab.id)) return null;
    sanitized.push({ id: tab.id, title: tab.title, url: tab.url });
  }
  return { tabs: sanitized, activeTabId, downloads, autoDownload, idleMinutes };
}

export function normalizeBrowserInput(input: BrowserInput): BrowserInput | null {
  if (!input || typeof input !== "object") return null;
  switch (input.action) {
    case "status": case "back": case "forward": case "reload": case "restart": case "clear": case "new_tab":
      return { action: input.action };
    case "open": {
      if (typeof input.url !== "string" || input.url.length > 4096 || !/^https?:\/\//i.test(input.url)) return null;
      try {
        const url = new URL(input.url);
        if (!url.hostname || url.username || url.password || url.href.length > 4096) return null;
        return { action: "open", url: url.href };
      } catch { return null; }
    }
    case "switch_tab": case "close_tab":
      return validId(input.tabId) ? { action: input.action, tabId: input.tabId } : null;
    case "settings":
      return typeof input.autoDownload === "boolean" && validIdle(input.idleMinutes)
        ? { action: "settings", autoDownload: input.autoDownload, idleMinutes: input.idleMinutes } : null;
    default: return null;
  }
}
