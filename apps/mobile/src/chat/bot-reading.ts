type Fragment = { key: string; groupKey?: string; start?: number; messageId?: string };
export type ReadingCell = { row: Fragment; y: number; height: number };
export type ReadingAnchor = { row: Fragment; top: number };
export type ReadingPosition = { following: boolean; anchors: ReadingAnchor[]; hasNewBody: boolean };

/** In an inverted list the screen top of a cell is measured from its far edge. */
export function readingAnchor(cells: Iterable<ReadingCell>, offset: number, viewport: number): ReadingAnchor | undefined {
  let full: ReadingAnchor | undefined, partial: ReadingAnchor | undefined;
  for (const { row, y, height } of cells) {
    const top = offset + viewport - y - height;
    if (height <= 0 || top >= viewport || top + height <= 0) continue;
    if (top >= 0 && top + height <= viewport) {
      if (!full || top < full.top) full = { row, top };
    } else if (!partial || top < partial.top) partial = { row, top };
  }
  return full ?? partial;
}

/** Chapter boundaries can move on finalization. Prefer the section containing the old UTF-16 start. */
export function readingIndex(rows: readonly Fragment[], target: Fragment) {
  const exact = rows.findIndex(row => row.key === target.key);
  if (exact >= 0 || (!target.groupKey && !target.messageId)) return exact;
  let result = -1, best = -Infinity;
  rows.forEach((row, index) => {
    const start = row.start ?? 0;
    const same = target.messageId ? row.messageId === target.messageId : row.groupKey === target.groupKey;
    if (same && start <= (target.start ?? 0) && start > best) {
      best = start;
      result = index;
    }
  });
  return result;
}

export function visibleAnchors(cells: Iterable<ReadingCell>, offset: number, viewport: number) {
  const visible: ReadingAnchor[] = [];
  for (const { row, y, height } of cells) {
    const top = offset + viewport - y - height;
    if (height > 0 && top < viewport && top + height > 0) visible.push({ row, top });
  }
  return visible.sort((a, b) => a.top - b.top);
}

export function cardOffset(cell: ReadingCell, viewport: number) {
  const top = cell.height > viewport ? 12 : (viewport - cell.height) / 2;
  return Math.max(0, cell.y + cell.height + top - viewport);
}
