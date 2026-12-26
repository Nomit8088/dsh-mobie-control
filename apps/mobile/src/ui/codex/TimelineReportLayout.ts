import type { SessionTimelineValue, TimelineReport } from "@dsh-mobile/protocol";

const MINUTE = 60_000;

type Tick = { at: number; top: number };

/** Map the time at the top of the viewport through both non-linear rulers. */
export function reportOffset(before: Tick[], after: Tick[], offset: number) {
  if (offset <= 0 || !before.length || !after.length) return 0;
  const i = before.findLastIndex(t => t.top <= offset);
  const a = before[i]!, b = before[i + 1];
  const time = b ? a.at + (b.at - a.at) * (offset - a.top) / (b.top - a.top) : a.at;
  const j = after.findLastIndex(t => t.at >= time);
  if (j < 0) return 0;
  const start = after[j]!, end = after[j + 1];
  return end ? start.top + (end.top - start.top) * (start.at - time) / (start.at - end.at) : start.top;
}

export function reportPeriod(period: number | undefined, level: number): string {
  if (!period || period < MINUTE) return `第${level + 1}层`;
  if (period % (1440 * MINUTE) === 0) return `${period / (1440 * MINUTE)}天`;
  if (period % (60 * MINUTE) === 0) return `${period / (60 * MINUTE)}小时`;
  return `${Number((period / MINUTE).toFixed(2))}分钟`;
}

export function reportTime(ms: number, date = false): string {
  const d = new Date(ms);
  const hhmm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return date ? `${d.getMonth() + 1}/${d.getDate()} ${hhmm}` : hhmm;
}

export function reportRange({ start, end }: TimelineReport): string {
  return `${reportTime(start, true)} – ${reportTime(end, new Date(start).toDateString() !== new Date(end).toDateString())}`;
}

/** One descending ruler for every column. Short intervals need a tap target,
 * and an overnight gap must not produce thousands of empty screenfuls. */
export function reportLayout({ reports, periodsMs }: Pick<SessionTimelineValue, "reports" | "periodsMs">, unit: number, minHeight = 48) {
  const sorted = reports.filter(r => r.end > r.start).sort((a, b) => b.end - a.end);
  const sample = sorted.find(r => r.level === 0) ?? sorted[0];
  const base = periodsMs?.[0] || (sample ? sample.end - sample.start : MINUTE);
  const levels = sorted.reduce((n, r) => Math.max(n, r.level + 1), periodsMs?.length ?? 0);
  const times = [...new Set(sorted.flatMap(r => [r.start, r.end]))].sort((a, b) => b - a);
  const positions = new Map<number, number>();
  const minBottom = new Map<number, number>();
  const tops = new Map<string, number>();
  const laneBottom = new Map<number, number>();
  let cursor = 0;
  let height = 0;
  const ticks = times.map((at, i) => {
    const delta = ((times[i - 1] ?? at) - at) / base;
    // Leave tiny offsets between nearly aligned rollups intact. Expand only
    // intervals that must fit a report card.
    height = Math.max(height + Math.min(8, delta) * unit, minBottom.get(at) ?? 0);
    positions.set(at, height);
    while (sorted[cursor]?.end === at) {
      const report = sorted[cursor++]!;
      const top = Math.max(height, laneBottom.get(report.level) ?? 0);
      tops.set(report.id, top);
      laneBottom.set(report.level, top + minHeight);
      minBottom.set(report.start, Math.max(top + minHeight, minBottom.get(report.start) ?? 0));
    }
    return { at, top: height, compressed: delta > 8 };
  });
  const columns = Array.from({ length: levels }, (_, level) => {
    const items = sorted.filter(r => r.level === level);
    const blocks = items.map((report, i) => {
      const top = tops.get(report.id)!;
      const next = items[i + 1];
      const bottom = Math.min(positions.get(report.start)!, next ? tops.get(next.id)! : Infinity);
      return { report, top, height: bottom - top };
    });
    return { level, title: reportPeriod(periodsMs?.[level], level), blocks };
  });
  return { columns, ticks, height };
}
