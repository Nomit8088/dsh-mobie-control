/** Pure display hints for durable message attachments; never used as file access coordinates. */
import type { ChatAttachmentView } from "../contracts/chat.ts";
import { formatByteSize } from "./limits.ts";

export type AttachmentFamily = "image" | "pdf" | "document" | "spreadsheet" | "slides" | "code" | "text" | "archive" | "audio" | "video" | "file";
export interface AttachmentPresentation {
  family: AttachmentFamily;
  badge: string;
  label: string;
  metadata: string;
}
const extension = (name: string): string => {
  const basename = name.split(/[\\/]/).at(-1) ?? name;
  const dot = basename.lastIndexOf(".");
  return dot > 0 && dot < basename.length - 1 ? basename.slice(dot + 1).toLowerCase() : "";
};
const types: Record<AttachmentFamily, { badge: string; label: string }> = {
  image: { badge: "IMG", label: "图片" }, pdf: { badge: "PDF", label: "PDF 文档" }, document: { badge: "DOC", label: "文档" },
  spreadsheet: { badge: "XLS", label: "电子表格" }, slides: { badge: "PPT", label: "演示文稿" }, code: { badge: "</>", label: "代码文件" },
  text: { badge: "TXT", label: "文本文件" }, archive: { badge: "ZIP", label: "压缩文件" }, audio: { badge: "AUD", label: "音频" },
  video: { badge: "VID", label: "视频" }, file: { badge: "FILE", label: "文件" },
};
function fileFamily(ext: string, mime: string): AttachmentFamily {
  if (mime === "application/pdf") return "pdf";
  if (/spreadsheet|excel|csv/.test(mime)) return "spreadsheet";
  if (/presentation|powerpoint/.test(mime)) return "slides";
  if (/wordprocessing|msword|rtf|opendocument.text/.test(mime)) return "document";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("image/")) return "image";
  if (/zip|compressed|tar|gzip|7z|rar/.test(mime)) return "archive";
  if (/json|javascript|typescript|xml|yaml|toml|python/.test(mime)) return "code";
  if (ext === "pdf") return "pdf";
  if (["doc", "docx", "odt", "rtf", "pages"].includes(ext)) return "document";
  if (["xls", "xlsx", "ods", "csv", "tsv", "numbers"].includes(ext)) return "spreadsheet";
  if (["ppt", "pptx", "odp", "key"].includes(ext)) return "slides";
  if (["zip", "7z", "rar", "tar", "gz", "bz2", "xz", "tgz"].includes(ext)) return "archive";
  if (["mp3", "wav", "flac", "aac", "m4a", "ogg", "opus"].includes(ext)) return "audio";
  if (["mp4", "webm", "mkv", "mov", "avi", "m4v"].includes(ext)) return "video";
  if (["png", "jpg", "jpeg", "gif", "webp", "heic", "avif", "bmp", "svg"].includes(ext)) return "image";
  if (["js", "jsx", "ts", "tsx", "py", "go", "rs", "java", "kt", "c", "cpp", "h", "css", "html", "json", "xml", "yaml", "yml", "toml", "sql", "sh", "ps1"].includes(ext)) return "code";
  if (mime.startsWith("text/") || ["txt", "md", "markdown", "log"].includes(ext)) return "text";
  return "file";
}
export function attachmentPresentation(attachment: ChatAttachmentView): AttachmentPresentation {
  const ext = extension(attachment.name);
  const mime = (attachment.mediaType ?? "").split(";", 1)[0]!.trim().toLowerCase();
  const family = attachment.kind === "image" ? "image" : fileFamily(ext, mime);
  const definition = types[family];
  const badge = family === "code" ? definition.badge : ext.length > 0 && ext.length <= 5 ? ext.toUpperCase() : definition.badge;
  const metadata = [definition.label];
  if (attachment.bytes !== undefined && Number.isFinite(attachment.bytes) && attachment.bytes >= 0) metadata.push(formatByteSize(attachment.bytes));
  if (attachment.kind === "image" && Number.isFinite(attachment.width) && Number.isFinite(attachment.height) && attachment.width! > 0 && attachment.height! > 0) {
    metadata.push(`${Math.round(attachment.width!)}×${Math.round(attachment.height!)}`);
  }
  if (family === "file" && mime.length > 0 && mime !== "application/octet-stream") metadata.push(mime);
  return { family, badge, label: definition.label, metadata: metadata.join(" · ") };
}

/** Stable display/lifecycle identity, independent of attachment object allocation. */
export function attachmentIdentity(attachment: ChatAttachmentView, scope = ""): string {
  return JSON.stringify([scope, attachment.attachmentId ?? null, attachment.kind, attachment.name, attachment.mediaType ?? null,
    attachment.bytes ?? null, attachment.width ?? null, attachment.height ?? null]);
}
export function thumbnailAspectRatio(attachment: ChatAttachmentView): number {
  const width = attachment.width, height = attachment.height;
  return width !== undefined && height !== undefined && Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
    ? Math.max(0.25, Math.min(4, width / height)) : 4 / 3;
}
export function thumbnailSize(attachment: ChatAttachmentView, maxWidth = 224, maxHeight = 240): { width: number; height: number } {
  const ratio = thumbnailAspectRatio(attachment);
  const naturalWidth = attachment.width !== undefined && Number.isFinite(attachment.width) && attachment.width > 0 ? attachment.width : maxWidth;
  const width = Math.min(maxWidth, maxHeight * ratio, naturalWidth);
  return { width, height: width / ratio };
}
/** The UI accepts only bounded raster image data, never remote URLs or active SVG. */
export function isImageDataUri(value: unknown): value is string {
  return typeof value === "string" && value.length <= 16 * 1024 * 1024 &&
    /^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/]+={0,2}$/i.test(value);
}
