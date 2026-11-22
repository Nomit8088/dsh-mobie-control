import assert from "node:assert/strict";
import test from "node:test";

import { transcriptRows } from "../src/chat/transcript.ts";

const message = (key, kind, time) => ({ kind: "item", key, item: { kind, time, text: key } });
const at = (date, hours, minutes) => new Date(2026, 10, date, hours, minutes).getTime();
const label = (day) => `2026年11月${day}日`;
const dateRow = (key, day) => ({ kind: "date", key: `date:${key}`, label: label(day) });

test("local day dividers follow message chronology across older history pages", () => {
  const newest = message("latest", "assistant", at(21, 0, 2));
  const prompt = message("prompt", "user", at(21, 0, 0));
  const earlierToday = message("earlier-today", "assistant", at(21, 0, 0));
  const yesterday = message("yesterday", "user", at(20, 23, 59));
  const activity = { kind: "tool-group", key: "tools", items: [] };
  assert.deepEqual(transcriptRows([newest, activity, prompt]), [newest, activity, prompt, dateRow("prompt", 21)]);
  assert.deepEqual(transcriptRows([newest, activity, prompt, earlierToday, yesterday]),
    [newest, activity, prompt, earlierToday, dateRow("earlier-today", 21), yesterday, dateRow("yesterday", 20)]);
});

test("a missing timestamp preserves the message without inserting a day", () => {
  const invalid = message("unknown-time", "assistant", 0);
  const previous = message("dated", "user", at(20, 18, 31));
  assert.deepEqual(transcriptRows([invalid, previous]), [invalid, previous, dateRow("dated", 20)]);
});
