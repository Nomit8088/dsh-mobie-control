import { VIEWER_LIMITS } from "./model.ts";

/** Strict CSV/TSV reader: quoted newlines, escaped quotes, uneven and empty fields. */
export function parseDelimited(text: string, separator: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let closed = false;
  let count = 0;
  const append = (): void => {
    row.push(field);
    field = "";
    closed = false;
    count += 1;
    if (count > VIEWER_LIMITS.spreadsheetCells) throw new Error("表格超过 250000 个单元格");
  };
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 1; } else { quoted = false; closed = true; }
      } else field += char;
      continue;
    }
    if (char === '"') {
      if (field || closed) throw new Error("引号字段格式无效");
      quoted = true;
    } else if (char === separator) append();
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i += 1;
      append(); rows.push(row); row = [];
    } else {
      if (closed) throw new Error("引号字段后存在多余内容");
      field += char;
    }
  }
  if (quoted) throw new Error("引号字段未闭合");
  if (field || closed || row.length || text.length === 0) { append(); rows.push(row); }
  return rows;
}
