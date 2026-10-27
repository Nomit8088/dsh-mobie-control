/** References only: raw images are resolved at the last trusted provider boundary. */
export type ImageMediaType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";
export interface TextPart { type: "text"; text: string }
export interface ImagePart { type: "image"; artifactId: string; mediaType: ImageMediaType; width: number; height: number }
export type AgentContent = string | Array<TextPart | ImagePart>;
export interface ResolvedImage extends ImagePart { dataBase64: string }
export interface ImageBudget { maxImages: number; maxImageBytes: number; maxTotalBytes: number; maxPixels: number }
/** Conservative transport defaults; callers may tighten these after device measurements. */
export const DEFAULT_IMAGE_BUDGET: Readonly<ImageBudget> = Object.freeze({ maxImages: 4, maxImageBytes: 2 * 1024 * 1024, maxTotalBytes: 4 * 1024 * 1024, maxPixels: 8_000_000 });
export type ArtifactResolver = (image: Readonly<ImagePart>, signal?: AbortSignal) => Promise<ResolvedImage>;
export class ImageContentError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.code = code; this.name = "ImageContentError"; }
}
export function isImagePart(value: unknown): value is ImagePart {
  if (typeof value !== "object" || value === null) return false;
  const part = value as Record<string, unknown>;
  return part.type === "image" && typeof part.artifactId === "string" && part.artifactId.length > 0 && part.artifactId.length <= 128 &&
    ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(String(part.mediaType)) &&
    Number.isSafeInteger(part.width) && Number(part.width) > 0 && Number.isSafeInteger(part.height) && Number(part.height) > 0 &&
    Object.keys(part).every((key) => ["type", "artifactId", "mediaType", "width", "height"].includes(key));
}
export function validContent(value: unknown): value is AgentContent {
  return typeof value === "string" || Array.isArray(value) && value.length <= 64 && value.every((part) => isImagePart(part) ||
    typeof part === "object" && part !== null && part.type === "text" && typeof part.text === "string" && Object.keys(part).every((key) => key === "type" || key === "text"));
}
export function contentParts(content: AgentContent): Array<TextPart | ImagePart> {
  return typeof content === "string" ? [{ type: "text", text: content }] : content.map((part) => ({ ...part }));
}
export function textOf(content: AgentContent): string { return typeof content === "string" ? content : content.filter((part): part is TextPart => part.type === "text").map((part) => part.text).join("\n"); }
export function cloneContent(content: AgentContent): AgentContent { return typeof content === "string" ? content : contentParts(content); }
export function hasImages(content: AgentContent): boolean { return Array.isArray(content) && content.some((part) => part.type === "image"); }
export function createImageBudget(input: Partial<ImageBudget> = {}): ImageBudget {
  const budget = { ...DEFAULT_IMAGE_BUDGET, ...input };
  for (const [key, value] of Object.entries(budget)) if (!Number.isSafeInteger(value) || value <= 0 || value > DEFAULT_IMAGE_BUDGET[key as keyof ImageBudget]) {
    throw new ImageContentError("device/too-large", "图片预算无效或超过手机安全上限");
  }
  return budget;
}
/** Resolver closes over the current trusted source/task/generation and rechecks every call. */
export async function resolveMessageImages<T extends { content: AgentContent }>(messages: readonly T[], options: {
  imageSupported: boolean; resolveArtifact?: ArtifactResolver; imageBudget?: Partial<ImageBudget>; signal?: AbortSignal;
}): Promise<Array<T & { resolvedContent: Array<TextPart | ResolvedImage> }>> {
  const budget = createImageBudget(options.imageBudget);
  for (const message of messages) if (!validContent(message.content)) throw new ImageContentError("protocol/args-invalid", "模型消息内容格式无效");
  const count = messages.reduce((n, message) => n + contentParts(message.content).filter((part) => part.type === "image").length, 0);
  if (count && !options.imageSupported) throw new ImageContentError("device/model-unsupported", "当前模型路由未验证图片输入能力，可继续使用结构化工具");
  if (count && !options.resolveArtifact) throw new ImageContentError("device/permission-revoked", "缺少当前任务的受控图片解析器");
  if (count > budget.maxImages) throw new ImageContentError("device/too-large", "图片数量超过当前请求预算");
  let totalBytes = 0;
  const result: Array<T & { resolvedContent: Array<TextPart | ResolvedImage> }> = [];
  for (const message of messages) {
    const resolvedContent: Array<TextPart | ResolvedImage> = [];
    for (const part of contentParts(message.content)) {
      options.signal?.throwIfAborted();
      if (part.type === "text") { resolvedContent.push(part); continue; }
      if (part.width * part.height > budget.maxPixels) throw new ImageContentError("device/too-large", "图片像素超过当前请求预算");
      const image = await options.resolveArtifact!(Object.freeze({ ...part }), options.signal);
      options.signal?.throwIfAborted();
      if (image.artifactId !== part.artifactId || image.type !== "image" || image.mediaType !== part.mediaType || image.width !== part.width || image.height !== part.height ||
        typeof image.dataBase64 !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(image.dataBase64) || !image.dataBase64.length) {
        throw new ImageContentError("device/conflict", "图片内容与受控引用不匹配");
      }
      const bytes = image.dataBase64.length / 4 * 3 - (image.dataBase64.endsWith("==") ? 2 : image.dataBase64.endsWith("=") ? 1 : 0);
      totalBytes += bytes;
      if (bytes > budget.maxImageBytes || totalBytes > budget.maxTotalBytes) throw new ImageContentError("device/too-large", "图片字节超过当前请求预算");
      resolvedContent.push({ ...part, dataBase64: image.dataBase64 });
    }
    result.push({ ...message, resolvedContent });
  }
  return result;
}
