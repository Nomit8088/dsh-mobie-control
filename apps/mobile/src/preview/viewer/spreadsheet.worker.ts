/// <reference lib="webworker" />
import { parseWorkbook } from "./spreadsheet.ts";

self.onmessage = (event: MessageEvent<{ data: Uint8Array; name: string }>) => {
  try {
    self.postMessage({ ok: true, value: parseWorkbook(event.data.data, event.data.name) });
  } catch (error) {
    self.postMessage({ ok: false, message: error instanceof Error ? error.message : "无法解析工作簿" });
  }
};
