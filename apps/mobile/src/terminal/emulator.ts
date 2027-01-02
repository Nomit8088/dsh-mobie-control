/**
 * Zero-dependency VT100 / xterm-256color / TrueColor terminal emulator (CET-085).
 *
 * Pure TypeScript so it runs identically in:
 * - Android WebView (bundled offline via esbuild into `terminal.generated.ts`)
 * - Node unit tests (`apps/mobile/test/terminal.test.mjs`)
 */

export interface CellStyle {
  /** -1 default, 0..255 indexed ANSI/256 color, or `0x1000000 | (r<<16) | (g<<8) | b` for 24-bit RGB. */
  fg: number;
  bg: number;
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  inverse: boolean;
  hidden: boolean;
  strike: boolean;
}

export interface TerminalCell {
  ch: string;
  width: 0 | 1 | 2;
  style: CellStyle;
}

export interface TerminalRenderSpan {
  text: string;
  fg: number;
  bg: number;
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  inverse: boolean;
  strike: boolean;
}

export interface TerminalRenderLine {
  spans: TerminalRenderSpan[];
}

export interface TerminalEmulatorOptions {
  cols?: number;
  rows?: number;
  scrollback?: number;
  onReply?: (data: string) => void;
  onTitleChange?: (title: string) => void;
}

const DEFAULT_STYLE: CellStyle = Object.freeze({
  fg: -1,
  bg: -1,
  bold: false,
  dim: false,
  italic: false,
  underline: false,
  inverse: false,
  hidden: false,
  strike: false,
});

function cloneStyle(style: CellStyle): CellStyle {
  return { ...style };
}

function sameStyle(a: CellStyle, b: CellStyle): boolean {
  return a.fg === b.fg
    && a.bg === b.bg
    && a.bold === b.bold
    && a.dim === b.dim
    && a.italic === b.italic
    && a.underline === b.underline
    && a.inverse === b.inverse
    && a.hidden === b.hidden
    && a.strike === b.strike;
}

function blankCell(style: CellStyle = DEFAULT_STYLE): TerminalCell {
  return { ch: " ", width: 1, style: cloneStyle(style) };
}

function makeRow(cols: number, style: CellStyle = DEFAULT_STYLE): TerminalCell[] {
  const row: TerminalCell[] = new Array(cols);
  for (let i = 0; i < cols; i++) row[i] = blankCell(style);
  return row;
}

function isWideCodePoint(cp: number): boolean {
  if (cp < 0x1100) return false;
  return (
    (cp >= 0x1100 && cp <= 0x115f)
    || cp === 0x2329 || cp === 0x232a
    || (cp >= 0x2e80 && cp <= 0x303e)
    || (cp >= 0x3040 && cp <= 0xa4cf)
    || (cp >= 0xac00 && cp <= 0xd7a3)
    || (cp >= 0xf900 && cp <= 0xfaff)
    || (cp >= 0xfe10 && cp <= 0xfe19)
    || (cp >= 0xfe30 && cp <= 0xfe6f)
    || (cp >= 0xff00 && cp <= 0xff60)
    || (cp >= 0xffe0 && cp <= 0xffe6)
    || (cp >= 0x1f300 && cp <= 0x1f9ff)
    || (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

/** Convert 0..255 ANSI color index or 24-bit RGB tag into CSS color string. */
export function resolveColorCss(color: number, ansi16: readonly string[]): string | null {
  if (color < 0) return null;
  if (color >= 0x1000000) {
    const r = (color >> 16) & 0xff;
    const g = (color >> 8) & 0xff;
    const b = color & 0xff;
    return `rgb(${r},${g},${b})`;
  }
  if (color < 16) return ansi16[color] ?? null;
  if (color < 232) {
    const idx = color - 16;
    const r = Math.floor(idx / 36);
    const g = Math.floor((idx % 36) / 6);
    const b = idx % 6;
    const step = (v: number) => (v === 0 ? 0 : 55 + v * 40);
    return `rgb(${step(r)},${step(g)},${step(b)})`;
  }
  if (color <= 255) {
    const gray = 8 + (color - 232) * 10;
    return `rgb(${gray},${gray},${gray})`;
  }
  return null;
}

type ParserState = "ground" | "esc" | "csi" | "osc" | "osc_esc" | "charset";

interface SavedBuffer {
  grid: TerminalCell[][];
  cx: number;
  cy: number;
  scrollTop: number;
  scrollBottom: number;
  style: CellStyle;
  wrapNext: boolean;
}

export class TerminalEmulator {
  cols: number;
  rows: number;
  readonly maxScrollback: number;
  private readonly onReply?: (data: string) => void;
  private readonly onTitleChange?: (title: string) => void;

  private grid: TerminalCell[][] = [];
  private scrollback: TerminalCell[][] = [];
  private cx = 0;
  private cy = 0;
  private wrapNext = false;
  private scrollTop = 0;
  private scrollBottom = 23;
  private style: CellStyle = cloneStyle(DEFAULT_STYLE);
  private savedCursor: { cx: number; cy: number; style: CellStyle } | null = null;

  private altScreen = false;
  private mainSaved: SavedBuffer | null = null;
  private cursorVisible = true;
  private applicationCursor = false;
  private bracketedPaste = false;
  private title = "";

  private state: ParserState = "ground";
  private csiBuf = "";
  private oscBuf = "";

  constructor(options: TerminalEmulatorOptions = {}) {
    this.cols = Math.max(2, Math.floor(options.cols ?? 80));
    this.rows = Math.max(1, Math.floor(options.rows ?? 24));
    this.maxScrollback = Math.max(0, Math.floor(options.scrollback ?? 2000));
    this.onReply = options.onReply;
    this.onTitleChange = options.onTitleChange;
    this.reset();
  }

  reset(): void {
    this.grid = Array.from({ length: this.rows }, () => makeRow(this.cols));
    this.scrollback = [];
    this.cx = 0;
    this.cy = 0;
    this.wrapNext = false;
    this.scrollTop = 0;
    this.scrollBottom = this.rows - 1;
    this.style = cloneStyle(DEFAULT_STYLE);
    this.savedCursor = null;
    this.altScreen = false;
    this.mainSaved = null;
    this.cursorVisible = true;
    this.applicationCursor = false;
    this.bracketedPaste = false;
    this.state = "ground";
    this.csiBuf = "";
    this.oscBuf = "";
  }

  resize(nextCols: number, nextRows: number): void {
    const cols = Math.max(2, Math.min(500, Math.floor(nextCols)));
    const rows = Math.max(1, Math.min(200, Math.floor(nextRows)));
    if (cols === this.cols && rows === this.rows) return;

    const adjustRow = (row: TerminalCell[]): TerminalCell[] => {
      if (row.length === cols) return row;
      if (row.length > cols) return row.slice(0, cols);
      const padded = row.slice();
      while (padded.length < cols) padded.push(blankCell());
      return padded;
    };

    const nextGrid = this.grid.map(adjustRow);
    if (rows > nextGrid.length) {
      while (nextGrid.length < rows) nextGrid.push(makeRow(cols));
    } else if (rows < nextGrid.length) {
      const overflow = nextGrid.length - rows;
      if (!this.altScreen && this.maxScrollback > 0) {
        for (let i = 0; i < overflow; i++) {
          this.pushScrollback(nextGrid[i]!);
        }
      }
      nextGrid.splice(0, overflow);
      this.cy = Math.max(0, this.cy - overflow);
    }

    this.cols = cols;
    this.rows = rows;
    this.grid = nextGrid;
    this.scrollTop = 0;
    this.scrollBottom = rows - 1;
    this.cx = Math.max(0, Math.min(cols - 1, this.cx));
    this.cy = Math.max(0, Math.min(rows - 1, this.cy));
    this.wrapNext = false;
  }

  getState() {
    return {
      cols: this.cols,
      rows: this.rows,
      cx: this.cx,
      cy: this.cy,
      cursorVisible: this.cursorVisible,
      altScreen: this.altScreen,
      applicationCursor: this.applicationCursor,
      bracketedPaste: this.bracketedPaste,
      title: this.title,
      scrollbackCount: this.scrollback.length,
    };
  }

  write(data: string): void {
    let i = 0;
    while (i < data.length) {
      const code = data.charCodeAt(i);

      if (this.state === "osc") {
        if (code === 0x07) {
          this.handleOsc(this.oscBuf);
          this.oscBuf = "";
          this.state = "ground";
        } else if (code === 0x1b) {
          this.state = "osc_esc";
        } else if (this.oscBuf.length < 4096) {
          this.oscBuf += data[i]!;
        }
        i++;
        continue;
      }

      if (this.state === "osc_esc") {
        if (code === 0x5c) { // '\'
          this.handleOsc(this.oscBuf);
          this.oscBuf = "";
          this.state = "ground";
          i++;
          continue;
        }
        this.oscBuf = "";
        this.state = "esc";
        // fall through to esc handling without advancing i
      }

      if (this.state === "charset") {
        this.state = "ground";
        i++;
        continue;
      }

      if (this.state === "esc") {
        const ch = data[i]!;
        i++;
        if (ch === "[") {
          this.state = "csi";
          this.csiBuf = "";
        } else if (ch === "]") {
          this.state = "osc";
          this.oscBuf = "";
        } else if (ch === "(" || ch === ")" || ch === "*" || ch === "+") {
          this.state = "charset";
        } else if (ch === "7") {
          this.savedCursor = { cx: this.cx, cy: this.cy, style: cloneStyle(this.style) };
          this.state = "ground";
        } else if (ch === "8") {
          if (this.savedCursor) {
            this.cx = Math.min(this.cols - 1, this.savedCursor.cx);
            this.cy = Math.min(this.rows - 1, this.savedCursor.cy);
            this.style = cloneStyle(this.savedCursor.style);
            this.wrapNext = false;
          }
          this.state = "ground";
        } else if (ch === "M") {
          this.reverseIndex();
          this.state = "ground";
        } else if (ch === "D") {
          this.index();
          this.state = "ground";
        } else if (ch === "E") {
          this.cx = 0;
          this.wrapNext = false;
          this.index();
          this.state = "ground";
        } else if (ch === "c") {
          this.reset();
        } else {
          this.state = "ground";
        }
        continue;
      }

      if (this.state === "csi") {
        const ch = data[i]!;
        i++;
        if (code >= 0x40 && code <= 0x7e) {
          this.handleCsi(this.csiBuf, ch);
          this.csiBuf = "";
          this.state = "ground";
        } else if (this.csiBuf.length < 256) {
          this.csiBuf += ch;
        }
        continue;
      }

      // Ground state
      if (code === 0x1b) {
        this.state = "esc";
        i++;
        continue;
      }
      if (code === 0x0d) { // CR
        this.cx = 0;
        this.wrapNext = false;
        i++;
        continue;
      }
      if (code === 0x0a || code === 0x0b || code === 0x0c) { // LF / VT / FF
        this.wrapNext = false;
        this.index();
        i++;
        continue;
      }
      if (code === 0x08) { // BS
        if (this.wrapNext) {
          this.wrapNext = false;
        } else if (this.cx > 0) {
          this.cx--;
        }
        i++;
        continue;
      }
      if (code === 0x09) { // TAB
        this.wrapNext = false;
        const nextTab = Math.min(this.cols - 1, (Math.floor(this.cx / 8) + 1) * 8);
        this.cx = nextTab;
        i++;
        continue;
      }
      if (code < 0x20 || code === 0x7f) {
        // Ignore other C0 controls (BEL, SI, SO, NUL, DEL)
        i++;
        continue;
      }

      // Printable character (handle UTF-16 surrogate pair)
      const cp = data.codePointAt(i)!;
      const charStr = cp > 0xffff ? data.slice(i, i + 2) : data[i]!;
      i += cp > 0xffff ? 2 : 1;
      this.putChar(charStr, isWideCodePoint(cp) ? 2 : 1);
    }
  }

  private putChar(ch: string, width: 1 | 2): void {
    if (this.wrapNext) {
      this.cx = 0;
      this.wrapNext = false;
      this.index();
    }
    if (width === 2 && this.cx >= this.cols - 1) {
      // Wide char does not fit at last column; pad space and wrap
      this.grid[this.cy]![this.cx] = blankCell(this.style);
      this.cx = 0;
      this.index();
    }
    const row = this.grid[this.cy]!;
    // Clear overlapping wide character if overwriting its trailing cell
    if (row[this.cx]?.width === 0 && this.cx > 0) {
      row[this.cx - 1] = blankCell(this.style);
    }
    row[this.cx] = { ch, width, style: cloneStyle(this.style) };
    if (width === 2 && this.cx + 1 < this.cols) {
      row[this.cx + 1] = { ch: "", width: 0, style: cloneStyle(this.style) };
    }
    const nextX = this.cx + width;
    if (nextX >= this.cols) {
      this.cx = this.cols - 1;
      this.wrapNext = true;
    } else {
      this.cx = nextX;
    }
  }

  private pushScrollback(row: TerminalCell[]): void {
    if (this.maxScrollback <= 0) return;
    this.scrollback.push(row);
    if (this.scrollback.length > this.maxScrollback) {
      this.scrollback.splice(0, this.scrollback.length - this.maxScrollback);
    }
  }

  private scrollUp(count = 1): void {
    const n = Math.max(1, Math.min(count, this.scrollBottom - this.scrollTop + 1));
    for (let k = 0; k < n; k++) {
      const removed = this.grid.splice(this.scrollTop, 1)[0];
      if (removed && !this.altScreen && this.scrollTop === 0 && this.scrollBottom === this.rows - 1) {
        this.pushScrollback(removed);
      }
      this.grid.splice(this.scrollBottom, 0, makeRow(this.cols, this.style));
    }
  }

  private scrollDown(count = 1): void {
    const n = Math.max(1, Math.min(count, this.scrollBottom - this.scrollTop + 1));
    for (let k = 0; k < n; k++) {
      this.grid.splice(this.scrollBottom, 1);
      this.grid.splice(this.scrollTop, 0, makeRow(this.cols, this.style));
    }
  }

  private index(): void {
    if (this.cy === this.scrollBottom) {
      this.scrollUp(1);
    } else if (this.cy < this.rows - 1) {
      this.cy++;
    }
  }

  private reverseIndex(): void {
    if (this.cy === this.scrollTop) {
      this.scrollDown(1);
    } else if (this.cy > 0) {
      this.cy--;
    }
  }

  private handleOsc(payload: string): void {
    const sep = payload.indexOf(";");
    if (sep < 0) return;
    const code = payload.slice(0, sep);
    const value = payload.slice(sep + 1);
    if (code === "0" || code === "2") {
      this.title = value;
      this.onTitleChange?.(value);
    }
  }

  private handleCsi(rawParams: string, finalChar: string): void {
    const isPrivate = rawParams.startsWith("?");
    const cleaned = isPrivate ? rawParams.slice(1) : rawParams.replace(/^[>=<]/, "");
    const parts = cleaned.length === 0 ? [] : cleaned.split(";").map((s) => (s === "" ? 0 : parseInt(s, 10)));
    const p = (idx: number, fallback: number): number => {
      const val = parts[idx];
      return val === undefined || Number.isNaN(val) || val === 0 ? fallback : val;
    };
    const p0 = (idx: number): number => {
      const val = parts[idx];
      return val === undefined || Number.isNaN(val) ? 0 : val;
    };

    if (isPrivate) {
      if (finalChar === "h" || finalChar === "l") {
        const enable = finalChar === "h";
        for (const mode of parts) {
          if (mode === 25) this.cursorVisible = enable;
          else if (mode === 1) this.applicationCursor = enable;
          else if (mode === 2004) this.bracketedPaste = enable;
          else if (mode === 1049 || mode === 1047 || mode === 47) {
            this.switchAltScreen(enable);
          }
        }
      }
      return;
    }

    switch (finalChar) {
      case "A": // CUU
        this.cy = Math.max(this.scrollTop, this.cy - p(0, 1));
        this.wrapNext = false;
        break;
      case "B": // CUD
        this.cy = Math.min(this.scrollBottom, this.cy + p(0, 1));
        this.wrapNext = false;
        break;
      case "C": // CUF
        this.cx = Math.min(this.cols - 1, this.cx + p(0, 1));
        this.wrapNext = false;
        break;
      case "D": // CUB
        this.cx = Math.max(0, this.cx - p(0, 1));
        this.wrapNext = false;
        break;
      case "E": // CNL
        this.cy = Math.min(this.scrollBottom, this.cy + p(0, 1));
        this.cx = 0;
        this.wrapNext = false;
        break;
      case "F": // CPL
        this.cy = Math.max(this.scrollTop, this.cy - p(0, 1));
        this.cx = 0;
        this.wrapNext = false;
        break;
      case "G": // CHA
        this.cx = Math.max(0, Math.min(this.cols - 1, p(0, 1) - 1));
        this.wrapNext = false;
        break;
      case "d": // VPA
        this.cy = Math.max(0, Math.min(this.rows - 1, p(0, 1) - 1));
        this.wrapNext = false;
        break;
      case "H":
      case "f": // CUP
        this.cy = Math.max(0, Math.min(this.rows - 1, p(0, 1) - 1));
        this.cx = Math.max(0, Math.min(this.cols - 1, p(1, 1) - 1));
        this.wrapNext = false;
        break;
      case "J": { // ED
        const mode = p0(0);
        if (mode === 0) {
          this.eraseInLine(0);
          for (let r = this.cy + 1; r < this.rows; r++) this.grid[r] = makeRow(this.cols, this.style);
        } else if (mode === 1) {
          for (let r = 0; r < this.cy; r++) this.grid[r] = makeRow(this.cols, this.style);
          this.eraseInLine(1);
        } else if (mode === 2 || mode === 3) {
          for (let r = 0; r < this.rows; r++) this.grid[r] = makeRow(this.cols, this.style);
          if (mode === 3) this.scrollback = [];
        }
        break;
      }
      case "K": // EL
        this.eraseInLine(p0(0));
        break;
      case "X": { // ECH
        const n = p(0, 1);
        const row = this.grid[this.cy]!;
        for (let c = this.cx; c < Math.min(this.cols, this.cx + n); c++) {
          row[c] = blankCell(this.style);
        }
        break;
      }
      case "L": { // IL
        if (this.cy >= this.scrollTop && this.cy <= this.scrollBottom) {
          const n = Math.min(p(0, 1), this.scrollBottom - this.cy + 1);
          for (let k = 0; k < n; k++) {
            this.grid.splice(this.scrollBottom, 1);
            this.grid.splice(this.cy, 0, makeRow(this.cols, this.style));
          }
        }
        break;
      }
      case "M": { // DL
        if (this.cy >= this.scrollTop && this.cy <= this.scrollBottom) {
          const n = Math.min(p(0, 1), this.scrollBottom - this.cy + 1);
          for (let k = 0; k < n; k++) {
            this.grid.splice(this.cy, 1);
            this.grid.splice(this.scrollBottom, 0, makeRow(this.cols, this.style));
          }
        }
        break;
      }
      case "@": { // ICH
        const n = Math.min(p(0, 1), this.cols - this.cx);
        const row = this.grid[this.cy]!;
        for (let k = 0; k < n; k++) {
          row.splice(this.cx, 0, blankCell(this.style));
          row.pop();
        }
        break;
      }
      case "P": { // DCH
        const n = Math.min(p(0, 1), this.cols - this.cx);
        const row = this.grid[this.cy]!;
        row.splice(this.cx, n);
        while (row.length < this.cols) row.push(blankCell(this.style));
        break;
      }
      case "S": // SU
        this.scrollUp(p(0, 1));
        break;
      case "T": // SD
        this.scrollDown(p(0, 1));
        break;
      case "r": { // DECSTBM
        const top = Math.max(0, Math.min(this.rows - 1, p(0, 1) - 1));
        const bottom = Math.max(top, Math.min(this.rows - 1, p(1, this.rows) - 1));
        this.scrollTop = top;
        this.scrollBottom = bottom;
        this.cx = 0;
        this.cy = 0;
        this.wrapNext = false;
        break;
      }
      case "m": // SGR
        this.applySgr(parts.length === 0 ? [0] : parts);
        break;
      case "n": // DSR
        if (p0(0) === 6) {
          this.onReply?.(`\x1b[${this.cy + 1};${this.cx + 1}R`);
        } else if (p0(0) === 5) {
          this.onReply?.("\x1b[0n");
        }
        break;
      case "s":
        this.savedCursor = { cx: this.cx, cy: this.cy, style: cloneStyle(this.style) };
        break;
      case "u":
        if (this.savedCursor) {
          this.cx = Math.min(this.cols - 1, this.savedCursor.cx);
          this.cy = Math.min(this.rows - 1, this.savedCursor.cy);
          this.style = cloneStyle(this.savedCursor.style);
          this.wrapNext = false;
        }
        break;
      default:
        break;
    }
  }

  private eraseInLine(mode: number): void {
    const row = this.grid[this.cy]!;
    if (mode === 0) {
      for (let c = this.cx; c < this.cols; c++) row[c] = blankCell(this.style);
    } else if (mode === 1) {
      for (let c = 0; c <= this.cx; c++) row[c] = blankCell(this.style);
    } else if (mode === 2) {
      for (let c = 0; c < this.cols; c++) row[c] = blankCell(this.style);
    }
  }

  private switchAltScreen(enable: boolean): void {
    if (enable && !this.altScreen) {
      this.mainSaved = {
        grid: this.grid,
        cx: this.cx,
        cy: this.cy,
        scrollTop: this.scrollTop,
        scrollBottom: this.scrollBottom,
        style: cloneStyle(this.style),
        wrapNext: this.wrapNext,
      };
      this.altScreen = true;
      this.grid = Array.from({ length: this.rows }, () => makeRow(this.cols));
      this.cx = 0;
      this.cy = 0;
      this.scrollTop = 0;
      this.scrollBottom = this.rows - 1;
      this.wrapNext = false;
    } else if (!enable && this.altScreen) {
      this.altScreen = false;
      if (this.mainSaved) {
        this.grid = this.mainSaved.grid;
        this.cx = Math.min(this.cols - 1, this.mainSaved.cx);
        this.cy = Math.min(this.rows - 1, this.mainSaved.cy);
        this.scrollTop = this.mainSaved.scrollTop;
        this.scrollBottom = Math.min(this.rows - 1, this.mainSaved.scrollBottom);
        this.style = cloneStyle(this.mainSaved.style);
        this.wrapNext = this.mainSaved.wrapNext;
        this.mainSaved = null;
      }
    }
  }

  private applySgr(codes: number[]): void {
    let i = 0;
    while (i < codes.length) {
      const c = codes[i]!;
      if (c === 0) {
        this.style = cloneStyle(DEFAULT_STYLE);
      } else if (c === 1) {
        this.style.bold = true;
      } else if (c === 2) {
        this.style.dim = true;
      } else if (c === 3) {
        this.style.italic = true;
      } else if (c === 4) {
        this.style.underline = true;
      } else if (c === 7) {
        this.style.inverse = true;
      } else if (c === 8) {
        this.style.hidden = true;
      } else if (c === 9) {
        this.style.strike = true;
      } else if (c === 22) {
        this.style.bold = false;
        this.style.dim = false;
      } else if (c === 23) {
        this.style.italic = false;
      } else if (c === 24) {
        this.style.underline = false;
      } else if (c === 27) {
        this.style.inverse = false;
      } else if (c === 28) {
        this.style.hidden = false;
      } else if (c === 29) {
        this.style.strike = false;
      } else if (c >= 30 && c <= 37) {
        this.style.fg = c - 30;
      } else if (c === 39) {
        this.style.fg = -1;
      } else if (c >= 40 && c <= 47) {
        this.style.bg = c - 40;
      } else if (c === 49) {
        this.style.bg = -1;
      } else if (c >= 90 && c <= 97) {
        this.style.fg = 8 + (c - 90);
      } else if (c >= 100 && c <= 107) {
        this.style.bg = 8 + (c - 100);
      } else if (c === 38 || c === 48) {
        const isFg = c === 38;
        const mode = codes[i + 1];
        if (mode === 5 && codes[i + 2] !== undefined) {
          const idx = Math.max(0, Math.min(255, codes[i + 2]!));
          if (isFg) this.style.fg = idx;
          else this.style.bg = idx;
          i += 2;
        } else if (mode === 2 && codes[i + 4] !== undefined) {
          const r = Math.max(0, Math.min(255, codes[i + 2]!));
          const g = Math.max(0, Math.min(255, codes[i + 3]!));
          const b = Math.max(0, Math.min(255, codes[i + 4]!));
          const packed = 0x1000000 | (r << 16) | (g << 8) | b;
          if (isFg) this.style.fg = packed;
          else this.style.bg = packed;
          i += 4;
        }
      }
      i++;
    }
  }

  getVisibleText(): string[] {
    return this.grid.map((row) =>
      row
        .filter((cell) => cell.width !== 0)
        .map((cell) => (cell.style.hidden ? " " : cell.ch))
        .join("")
        .replace(/\s+$/, ""),
    );
  }

  getAllRenderLines(): { lines: TerminalRenderLine[]; cursorRow: number; cursorCol: number; cursorVisible: boolean } {
    const combined = this.altScreen ? this.grid : [...this.scrollback, ...this.grid];
    const cursorRow = (this.altScreen ? 0 : this.scrollback.length) + this.cy;
    const lines: TerminalRenderLine[] = combined.map((row) => {
      // Find last non-default-blank cell to keep DOM spans lean
      let last = row.length - 1;
      while (last >= 0 && row[last]!.ch === " " && sameStyle(row[last]!.style, DEFAULT_STYLE)) {
        last--;
      }
      const spans: TerminalRenderSpan[] = [];
      let curStyle: CellStyle | null = null;
      let buf = "";
      const flush = () => {
        if (!buf || !curStyle) return;
        spans.push({
          text: buf,
          fg: curStyle.fg,
          bg: curStyle.bg,
          bold: curStyle.bold,
          dim: curStyle.dim,
          italic: curStyle.italic,
          underline: curStyle.underline,
          inverse: curStyle.inverse,
          strike: curStyle.strike,
        });
        buf = "";
      };
      for (let c = 0; c <= last; c++) {
        const cell = row[c]!;
        if (cell.width === 0) continue;
        const ch = cell.style.hidden ? " " : cell.ch;
        if (!curStyle || !sameStyle(curStyle, cell.style)) {
          flush();
          curStyle = cell.style;
        }
        buf += ch;
      }
      flush();
      return { spans };
    });
    return {
      lines,
      cursorRow,
      cursorCol: this.cx,
      cursorVisible: this.cursorVisible,
    };
  }
}
