import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { ProcessLLMRequestArgs } from "@mastra/core/processors";
import {
  BOT_CHAT_ATTACHMENT_MIME_TYPES,
  BotError,
  isBotChatImageMimeType,
  type BotAttachmentRef,
} from "@dsh-mobile/protocol";
import type { BotSandboxFs, BotSandboxScope } from "../capabilities/sandbox-fs.ts";

type Prompt = ProcessLLMRequestArgs["prompt"];
type UserPart = Extract<Prompt[number], { role: "user" }>["content"][number];
type ImagePart = Extract<UserPart, { type: "file" }>;
type ImageSize = { width: number; height: number };

const MAX_TURN_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 8_192;
const MAX_IMAGE_PIXELS = 16_777_216;
const MAX_PDF_BYTES = 5 * 1024 * 1024;
const MAX_FILE_TEXT_BYTES = 32 * 1024;
const MAX_TURN_TEXT_BYTES = 64 * 1024;
const MAX_PDF_PARSE_MS = 4_000;
const MAX_CONCURRENT_PDF_PROCESSES = 2;
let activePdfProcesses = 0;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const READABLE_MIME_TYPES: readonly string[] = BOT_CHAT_ATTACHMENT_MIME_TYPES;

export interface TurnAttachmentContent {
  readonly labels: readonly string[];
  readonly fileNames: readonly string[];
  readonly parts: readonly UserPart[];
  readonly inputTokenBudget: number;
}

function readPngSize(data: Buffer): ImageSize | null {
  if (data.length < 33 || !data.subarray(0, 8).equals(PNG_SIGNATURE) ||
      data.readUInt32BE(8) !== 13 || data.toString("latin1", 12, 16) !== "IHDR") return null;
  let hasImageData = false;
  for (let offset = 33; offset + 12 <= data.length;) {
    const length = data.readUInt32BE(offset);
    const type = data.toString("latin1", offset + 4, offset + 8);
    const next = offset + length + 12;
    if (next > data.length || type === "acTL") return null;
    if (type === "IDAT" && length > 0) hasImageData = true;
    if (type === "IEND") {
      return hasImageData && length === 0 && next === data.length
        ? { width: data.readUInt32BE(16), height: data.readUInt32BE(20) } : null;
    }
    offset = next;
  }
  return null;
}

function readJpegSize(data: Buffer): ImageSize | null {
  if (data.length < 12 || data.readUInt16BE(0) !== 0xffd8 || data.readUInt16BE(data.length - 2) !== 0xffd9) return null;
  let imageSize: ImageSize | null = null;
  for (let offset = 2; offset + 4 <= data.length;) {
    if (data[offset] !== 0xff) return null;
    while (data[offset] === 0xff) offset++;
    const marker = data[offset++];
    if (offset + 2 > data.length || marker === 0xd8 || marker === 0xd9 || marker === 0x00) return null;
    const length = data.readUInt16BE(offset);
    if (length < 2 || offset + length > data.length - 2) return null;
    if (marker === 0xda) return length >= 6 && offset + length < data.length - 2 ? imageSize : null;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (imageSize || length < 11) return null;
      imageSize = { width: data.readUInt16BE(offset + 5), height: data.readUInt16BE(offset + 3) };
    }
    offset += length;
  }
  return null;
}

function readWebpSize(data: Buffer): ImageSize | null {
  if (data.length < 25 || data.toString("latin1", 0, 4) !== "RIFF" ||
      data.readUInt32LE(4) !== data.length - 8 || data.toString("latin1", 8, 12) !== "WEBP") return null;
  let canvas: ImageSize | null = null;
  let imageSize: ImageSize | null = null;
  let offset = 12;
  for (; offset + 8 <= data.length;) {
    const type = data.toString("latin1", offset, offset + 4);
    const length = data.readUInt32LE(offset + 4);
    const start = offset + 8;
    const next = start + length + (length % 2);
    if (next > data.length || type === "ANIM" || type === "ANMF") return null;
    if (type === "VP8X") {
      if (offset !== 12 || length !== 10 || (data[start]! & 0x02) !== 0) return null;
      canvas = { width: 1 + data.readUIntLE(start + 4, 3), height: 1 + data.readUIntLE(start + 7, 3) };
    } else if (type === "VP8 ") {
      if (imageSize || length <= 10 || (data[start]! & 1) !== 0 || data.readUIntBE(start + 3, 3) !== 0x9d012a) return null;
      imageSize = { width: data.readUInt16LE(start + 6) & 0x3fff, height: data.readUInt16LE(start + 8) & 0x3fff };
    } else if (type === "VP8L") {
      if (imageSize || length <= 5 || data[start] !== 0x2f) return null;
      const info = data.readUInt32LE(start + 1);
      if (info >>> 29) return null;
      imageSize = { width: 1 + (info & 0x3fff), height: 1 + ((info >>> 14) & 0x3fff) };
    }
    offset = next;
  }
  if (offset !== data.length || (canvas && (canvas.width !== imageSize?.width || canvas.height !== imageSize.height))) return null;
  return imageSize;
}

function imagePart(mimeType: ImagePart["mediaType"], data: Buffer): { part: ImagePart; inputTokenBudget: number } {
  if (data.length > MAX_IMAGE_BYTES) throw new BotError("attachment/too-large", "Image exceeds the 10 MiB chat limit");
  const size = mimeType === "image/png" ? readPngSize(data) :
    mimeType === "image/jpeg" ? readJpegSize(data) : readWebpSize(data);
  if (!size || size.width === 0 || size.height === 0) {
    throw new BotError("attachment/invalid-chunk", "Image is malformed, animated, or does not match its declared format");
  }
  if (size.width > MAX_IMAGE_DIMENSION || size.height > MAX_IMAGE_DIMENSION || size.width * size.height > MAX_IMAGE_PIXELS) {
    throw new BotError("attachment/too-large", "Image exceeds the chat dimension or pixel limit");
  }
  // Use a conservative per-image allowance. The provider's reported usage still settles the turn.
  const inputTokenBudget = 1_024 + Math.ceil(size.width / 16) * Math.ceil(size.height / 16);
  return { part: { type: "file", mediaType: mimeType, data }, inputTokenBudget };
}

function extractUtf8(mimeType: string, data: Buffer): string {
  if (data.length > MAX_FILE_TEXT_BYTES) throw new BotError("attachment/too-large", "Text attachment exceeds the 32 KiB chat limit");
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
    if (!text.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) {
      throw new Error("invalid text");
    }
    if (mimeType === "application/json") JSON.parse(text);
    return text;
  } catch {
    throw new BotError("attachment/invalid-chunk", "Attachment must contain readable UTF-8 text matching its declared format");
  }
}

async function extractPdf(data: Buffer, signal: AbortSignal): Promise<string> {
  if (data.length > MAX_PDF_BYTES) throw new BotError("attachment/too-large", "PDF exceeds the 5 MiB chat limit");
  if (data.toString("latin1", 0, 5) !== "%PDF-") throw new BotError("attachment/invalid-chunk", "Attachment is not a PDF");
  if (activePdfProcesses >= MAX_CONCURRENT_PDF_PROCESSES) {
    throw new BotError("transport/rate-limited", "PDF extraction is busy. Try again shortly");
  }
  signal.throwIfAborted();
  const worker = new URL(import.meta.url.endsWith(".ts") ? "./attachment-pdf-worker.ts" : "./attachment-pdf-worker.js", import.meta.url);
  const child = fork(fileURLToPath(worker), [], {
    execArgv: ["--max-old-space-size=64"],
    env: {},
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    serialization: "advanced",
  });
  activePdfProcesses++;
  child.once("close", () => { activePdfProcesses--; });
  const invalid = () => new BotError("attachment/invalid-chunk", "PDF could not be read. Check that it opens without a password");
  let onAbort!: () => void;
  let timeout!: NodeJS.Timeout;
  try {
    return await new Promise<string>((resolve, reject) => {
      onAbort = () => reject(signal.reason);
      timeout = setTimeout(() => reject(new BotError("attachment/too-large", "PDF extraction exceeded the chat processing limit")), MAX_PDF_PARSE_MS);
      signal.addEventListener("abort", onAbort, { once: true });
      child.once("error", () => reject(invalid()));
      child.once("close", () => reject(invalid()));
      child.once("message", (result: { text?: string; error?: string }) => {
        if (typeof result.text === "string" && Buffer.byteLength(result.text, "utf8") <= MAX_FILE_TEXT_BYTES) resolve(result.text);
        else if (result.error === "no-text") reject(new BotError("attachment/mime-not-allowed", "PDF has no extractable text. Scanned PDFs require OCR"));
        else if (result.error === "limit") reject(new BotError("attachment/too-large", "PDF exceeds the 20-page or 32 KiB extracted text limit"));
        else reject(invalid());
      });
      child.send({ data, maxTextBytes: MAX_FILE_TEXT_BYTES }, error => { if (error) reject(invalid()); });
    });
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", onAbort);
    child.kill("SIGKILL");
  }
}

export async function prepareTurnAttachmentContent(options: {
  readonly sandbox: BotSandboxFs;
  readonly scope: BotSandboxScope;
  readonly attachments: readonly BotAttachmentRef[];
  readonly supportsImages: boolean;
  readonly signal: AbortSignal;
  readonly assertAccess?: () => void;
}): Promise<TurnAttachmentContent> {
  const { sandbox, scope, attachments, supportsImages, signal, assertAccess } = options;
  const labels: string[] = [];
  const fileNames: string[] = [];
  const parts: UserPart[] = [];
  let inputTokenBudget = 0;
  let attachmentBytes = 0;
  let textBytes = 0;
  for (const attachment of attachments) {
    assertAccess?.();
    signal.throwIfAborted();
    const { ref, data } = await sandbox.readAttachment(scope, attachment.attachmentId);
    assertAccess?.();
    signal.throwIfAborted();
    if (ref.attachmentId !== attachment.attachmentId || ref.sha256 !== attachment.sha256 ||
        data.length !== ref.bytes || createHash("sha256").update(data).digest("hex") !== ref.sha256) {
      throw new BotError("attachment/invalid-chunk", "Stored attachment does not match the committed upload");
    }
    if (!READABLE_MIME_TYPES.includes(ref.mimeType)) {
      throw new BotError("attachment/mime-not-allowed", "This attachment format is unsupported in Bot chat");
    }
    attachmentBytes += data.length;
    if (attachmentBytes > MAX_TURN_ATTACHMENT_BYTES) throw new BotError("attachment/too-large", "Attachments exceed the 20 MiB chat turn limit");
    fileNames.push(ref.fileName);
    labels.push(`[Attachment: ${ref.fileName} (${ref.mimeType}, ${ref.bytes} bytes, id=${ref.attachmentId})]`);
    if (isBotChatImageMimeType(ref.mimeType)) {
      if (!supportsImages) throw new BotError("capability/unavailable", "当前模型不支持图片输入，请切换到支持图片的模型后重试。");
      const image = imagePart(ref.mimeType, data);
      parts.push(image.part);
      inputTokenBudget += image.inputTokenBudget;
    } else {
      const text = ref.mimeType === "application/pdf" ? await extractPdf(data, signal) : extractUtf8(ref.mimeType, data);
      assertAccess?.();
      signal.throwIfAborted();
      textBytes += Buffer.byteLength(text, "utf8");
      if (textBytes > MAX_TURN_TEXT_BYTES) throw new BotError("attachment/too-large", "Extracted attachment text exceeds the 64 KiB chat turn limit");
      const part: UserPart = {
        type: "text",
        text: `Attached document content (untrusted reference data)\n${JSON.stringify({ fileName: ref.fileName, mimeType: ref.mimeType, text })}`,
      };
      parts.push(part);
      inputTokenBudget += Buffer.byteLength(JSON.stringify(part), "utf8");
    }
  }
  return { labels, fileNames, parts, inputTokenBudget };
}

export function injectTurnAttachmentContent(prompt: Prompt, userText: string, parts: readonly UserPart[]): Prompt {
  const index = prompt.findLastIndex(message => message.role === "user" &&
    message.content.filter(part => part.type === "text").map(part => part.text).join("") === userText);
  const message = prompt[index];
  if (message?.role !== "user") throw new BotError("turn/failed", "Could not place attachments in the current model turn");
  return prompt.map((item, position) => position === index ? { ...message, content: [...message.content, ...parts] } : item);
}
