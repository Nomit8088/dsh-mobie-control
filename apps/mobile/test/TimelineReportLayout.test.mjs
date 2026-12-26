import assert from "node:assert/strict";
import { test } from "node:test";
import { reportLayout, reportOffset, reportPeriod, reportRange } from "../src/ui/codex/TimelineReportLayout.ts";

const minute = 60_000;
const report = (id, level, start, end) => ({ id, level, start: start * minute, end: end * minute });

test("zoom and refresh retain the visible time even between changed report boundaries", () => {
  const old = [{ at: 100, top: 0 }, { at: 80, top: 60 }, { at: 40, top: 180 }];
  const next = [{ at: 120, top: 0 }, { at: 100, top: 90 }, { at: 60, top: 270 }, { at: 40, top: 360 }];
  assert.equal(reportOffset(old, next, 0), 0);
  assert.equal(reportOffset(old, next, 30), 135);
  assert.equal(reportOffset(old, next, 90), 225);
  assert.equal(reportOffset(next, old, 225), 90);
  assert.equal(reportOffset(old, next.slice(0, 2), 150), 90);
  assert.equal(reportOffset(old, [], 10), 0);
});

test("report columns share a descending time ruler and leave uncovered intervals blank", () => {
  const reports = Object.freeze([
    report("early", 0, 0, 15), report("hour", 1, 0, 60), report("last", 0, 60, 75), report("middle", 0, 45, 60),
  ]);
  const view = { reports, periodsMs: [15 * minute, 60 * minute, 240 * minute] };
  for (const size of [48, 60, 200]) {
    const { columns, ticks, height } = reportLayout(view, size);
    assert.equal(height, size * 5);
    assert.deepEqual(ticks.map(t => t.at / minute), [75, 60, 45, 15, 0]);
    assert.deepEqual(columns.map(c => c.title), ["15分钟", "1小时", "4小时"]);
    assert.deepEqual(columns[0].blocks.map(b => [b.report.id, b.top, b.height]), [
      ["last", 0, size], ["middle", size, size], ["early", 4 * size, size],
    ]);
    assert.deepEqual(columns[1].blocks, [{ report: reports[1], top: size, height: size * 4 }]);
    assert.deepEqual(columns[2].blocks, []);
  }
});

test("custom levels, absent periods, empty and truncated history never assume default periods", () => {
  assert.deepEqual(reportLayout({ reports: [] }, 60), { columns: [], ticks: [], height: 0 });
  assert.equal(reportPeriod(90 * minute, 1), "90分钟");
  assert.equal(reportPeriod(1440 * minute, 2), "1天");
  const { columns } = reportLayout({ reports: [report("rollup", 4, 0, 120)] }, 60);
  assert.equal(columns[4].title, "第5层");
  assert.equal(columns[4].blocks[0].height, 60);
});

test("short and overlapping intervals stay tappable and a long gap stays bounded", () => {
  const reports = [report("r1", 0, 0, 0.1), report("r2", 0, 0.05, 0.15), report("r3", 0, 100000, 100001), report("r4", 0, 0.04, 0.15)];
  const { columns, ticks, height } = reportLayout({ reports, periodsMs: [15 * minute] }, 60);
  assert.ok(ticks.some(t => t.compressed));
  assert.ok(height < 1000);
  const blocks = columns[0].blocks;
  for (const [index, block] of blocks.entries()) {
    assert.ok(block.height >= 48);
    assert.ok(block.top + block.height <= (blocks[index + 1]?.top ?? height));
  }
});

test("report details keep both local dates when an interval crosses midnight", () => {
  const start = new Date(2026, 10, 2, 23, 53).getTime();
  assert.equal(reportRange({ start, end: start + 5 * minute }), "11/2 23:53 – 23:58");
  assert.equal(reportRange({ start, end: start + 15 * minute }), "11/2 23:53 – 11/3 00:08");
});

test("large type expands short report rows without losing shared time boundaries", () => {
  const reports = [report("a", 0, 0, 1), report("b", 0, 1, 2), report("group", 1, 0, 2)];
  const { columns, ticks } = reportLayout({ reports, periodsMs: [15 * minute, 60 * minute] }, 80, 72);
  assert.deepEqual(ticks.map(t => t.top), [0, 72, 144]);
  assert.deepEqual(columns[0].blocks.map(b => b.height), [72, 72]);
  assert.equal(columns[1].blocks[0].height, 144);
});
