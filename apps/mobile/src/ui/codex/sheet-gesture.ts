export function sheetAction(dy: number, vy: number, height: number, expanded: boolean) {
  const threshold = Math.max(72, Math.min(160, height * 0.25));
  if (dy > threshold || (dy > 18 && vy > 0.9)) return "close";
  if (dy < -44 || (dy < -16 && vy < -0.8)) return "expand";
  if (expanded && dy > 42) return "collapse";
  return "restore";
}

export function taskSheetAction(dy: number, height: number) {
  if (dy > Math.min(80, height * 0.16)) return "close";
  return dy < -38 ? "expand" : "restore";
}

export function captureSheetDrag(dx: number, dy: number, fromHeader: boolean, scrollY: number) {
  return Math.abs(dy) > 9 && Math.abs(dy) > Math.abs(dx) * 1.4 && (fromHeader || (scrollY <= 1 && dy > 0));
}
