// Browser-only entry, compiled and checked independently from the React Native app.
import * as XLSX from "xlsx";
import { VIEWER_LIMITS } from "./model.ts";

export interface SheetCell { address: string; text: string; value: string; formula?: string }
export interface SheetTable { name: string; rows: number; columns: number; cells: Record<string, SheetCell>; merges: string[] }

/** Values remain literal; saved formula results are never recalculated. */
export function parseWorkbook(data: Uint8Array, name: string): { sheets: SheetTable[]; formulaCount: number; missingResults: number } {
  if (data.byteLength > VIEWER_LIMITS.spreadsheetBytes) throw new Error("表格文件超过 16 MiB");
  const delimited = /\.(csv|tsv)$/i.test(name);
  let workbook: XLSX.WorkBook;
  if (delimited) {
    let text: string;
    if (data[0] === 0xff && data[1] === 0xfe) text = new TextDecoder("utf-16le", { fatal: true }).decode(data);
    else if (data[0] === 0xfe && data[1] === 0xff) text = new TextDecoder("utf-16be", { fatal: true }).decode(data);
    else text = new TextDecoder("utf-8", { fatal: true }).decode(data);
    const rows = parseDelimited(text.replace(/^\uFEFF/, ""), /\.tsv$/i.test(name) ? "\t" : ",");
    workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), "数据");
  } else {
    workbook = XLSX.read(data, { type: "array", cellFormula: true, cellText: true, cellDates: false, cellHTML: false, cellStyles: false, bookVBA: false, WTF: false });
  }
  let totalCells = 0;
  let formulaCount = 0;
  let missingResults = 0;
  const sheets = workbook.SheetNames.map((sheetName): SheetTable => {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) throw new Error("工作表不存在");
    const range = XLSX.utils.decode_range(sheet["!ref"] ?? "A1:A1");
    const rows = range.e.r + 1;
    const columns = range.e.c + 1;
    totalCells += rows * columns;
    if (!Number.isSafeInteger(totalCells) || totalCells > VIEWER_LIMITS.spreadsheetCells) throw new Error("工作簿超过 250000 个单元格");
    const cells: Record<string, SheetCell> = {};
    for (const [address, raw] of Object.entries(sheet)) {
      if (address.startsWith("!") || !/^[A-Z]+[1-9]\d*$/.test(address)) continue;
      const cell = raw as XLSX.CellObject;
      const formula = typeof cell.f === "string" ? cell.f : undefined;
      if (formula !== undefined) {
        formulaCount += 1;
        if (cell.v === undefined || cell.v === null) missingResults += 1;
      }
      const value = cell.v === undefined || cell.v === null ? "" : String(cell.v);
      const text = typeof cell.w === "string" ? cell.w : value;
      cells[address] = { address, text, value, ...(formula === undefined ? {} : { formula }) };
    }
    return { name: sheetName, rows, columns, cells, merges: (sheet["!merges"] ?? []).map((merge) => XLSX.utils.encode_range(merge)) };
  });
  return { sheets, formulaCount, missingResults };
}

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
