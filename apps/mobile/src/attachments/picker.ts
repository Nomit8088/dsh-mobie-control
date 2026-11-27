/**
 * Phone-side attachment pickers (protocol §5.10.1).
 *
 * Platform code: talks to Expo modules but never React / React Native, so the
 * store stays React-free and the pure limit helpers (`limits.ts`, `bytes.ts`)
 * remain unit-testable under `node --test`.
 *
 * Contract used by the UI composer:
 *   pickFromCamera({ limits, maxCount })  -> { attachments, error? }
 *   pickFromLibrary({ limits, maxCount }) -> { attachments, error? }
 *   pickFromFiles({ limits, maxCount })   -> { attachments, error? }
 *   readAttachmentBytes(draft)            -> Uint8Array
 *
 * None of the pickers throw: user cancellation, denied permissions, an
 * unsupported file type or a size rejection all come back as `error` (already
 * localized) with whatever was accepted in `attachments`.
 *
 * Images are normalised to JPEG with a 2048px long edge and the 0.8/0.6/0.4
 * quality ladder; when even q=0.4 is too large the encoder shrinks the long
 * edge (1600 → 1280 → 1024 → 768) before failing. Files are uploaded byte for
 * byte (protocol: 单个文件按原字节保存，不做内容转换).
 */
import * as DocumentPicker from "expo-document-picker";
import { File, Paths } from "expo-file-system";
import { manipulateAsync, SaveFormat, type Action } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import type { DraftAttachment, AttachmentLimits } from "./types.ts";
import {
  IMAGE_DIMENSION_STEPS,
  IMAGE_QUALITY_STEPS,
  MAX_IMAGE_DIMENSION,
  attachmentCountError,
  attachmentSizeError,
  formatByteSize,
  imageResizeFor,
  imageTargetMaxBytes,
  jpegNameFor,
  makeAttachmentLocalId,
} from "./limits.ts";
import { makePastedTextFilename } from "./long-text.ts";

export { splitIntoChunks } from "./bytes.ts";

/** Arguments shared by every picker entry point. */
export interface AttachmentPickInput {
  /** Limits announced by the bridge (defaults when offline). */
  limits: AttachmentLimits;
  /** How many more drafts the composer can accept right now (remaining slots). */
  maxCount: number;
}

/** Result of one picker launch. Never throws. */
export interface AttachmentPickResult {
  /** Accepted drafts; empty on cancel or when everything was rejected. */
  attachments: DraftAttachment[];
  /** Localized error for the user (partial success keeps the accepted drafts). */
  error?: string;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function effectiveMaxCount(input: AttachmentPickInput): number {
  const wireMax = Number.isSafeInteger(input.limits.maxCount) ? input.limits.maxCount : 0;
  const remaining = Number.isSafeInteger(input.maxCount) ? input.maxCount : 0;
  return Math.max(0, Math.min(wireMax, remaining));
}

/** Exact on-disk size; falls back to a full read when `size` is unavailable. */
async function measureFile(uri: string): Promise<number> {
  const file = new File(uri);
  const declared = file.size;
  if (Number.isSafeInteger(declared) && declared > 0) return declared;
  const bytes = await file.bytes();
  return bytes.length;
}

function discardTempFile(uri: string): void {
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // Cache cleanup is best effort; never fail the pick because of it.
  }
}

interface EncodedImage {
  uri: string;
  width: number;
  height: number;
  byteLength: number;
}

/**
 * Encode one picked image to JPEG under `targetBytes`.
 * Tries 2048px at q0.8/0.6/0.4, then 1600/1280/1024/768 at q0.4.
 */
async function encodeImage(asset: ImagePicker.ImagePickerAsset, targetBytes: number): Promise<EncodedImage> {
  const attempts: Array<{ maxDimension: number; quality: number }> = IMAGE_QUALITY_STEPS.map((quality) => ({
    maxDimension: MAX_IMAGE_DIMENSION,
    quality,
  }));
  for (const maxDimension of IMAGE_DIMENSION_STEPS) attempts.push({ maxDimension, quality: 0.4 });

  let smallest: EncodedImage | undefined;
  for (const attempt of attempts) {
    const resize = imageResizeFor(asset.width, asset.height, attempt.maxDimension);
    const actions: Action[] = resize === undefined ? [] : [{ resize }];
    const encoded = await manipulateAsync(asset.uri, actions, {
      compress: attempt.quality,
      format: SaveFormat.JPEG,
    });
    const byteLength = await measureFile(encoded.uri);
    if (byteLength <= 0) {
      discardTempFile(encoded.uri);
      throw new Error("无法读取压缩后的图片大小");
    }
    const candidate: EncodedImage = {
      uri: encoded.uri,
      width: encoded.width,
      height: encoded.height,
      byteLength,
    };
    if (smallest === undefined || candidate.byteLength < smallest.byteLength) {
      if (smallest !== undefined) discardTempFile(smallest.uri);
      smallest = candidate;
    } else {
      discardTempFile(candidate.uri);
    }
    if (candidate.byteLength <= targetBytes) return candidate;
  }
  if (smallest !== undefined) discardTempFile(smallest.uri);
  throw new Error(`图片压缩后仍超过 ${formatByteSize(targetBytes)}，请换一张更小的图片`);
}

async function imageDraft(asset: ImagePicker.ImagePickerAsset, targetBytes: number): Promise<DraftAttachment> {
  const encoded = await encodeImage(asset, targetBytes);
  const fallbackName = `photo-${Date.now()}.jpg`;
  return {
    localId: makeAttachmentLocalId(),
    kind: "image",
    name: jpegNameFor(asset.fileName ?? undefined, fallbackName),
    mediaType: "image/jpeg",
    byteLength: encoded.byteLength,
    uri: encoded.uri,
    width: encoded.width,
    height: encoded.height,
  };
}

async function pickImages(mode: "camera" | "library", input: AttachmentPickInput): Promise<AttachmentPickResult> {
  const maxCount = effectiveMaxCount(input);
  if (maxCount <= 0) {
    return { attachments: [], error: attachmentCountError(1, 0) };
  }
  try {
    if (mode === "camera") {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        return { attachments: [], error: "需要相机权限才能拍照作为附件" };
      }
    } else {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted && permission.canAskAgain === false) {
        return { attachments: [], error: "需要相册权限才能选择图片，请在系统设置中开启" };
      }
    }
    const result = mode === "camera"
      ? await ImagePicker.launchCameraAsync({
          mediaTypes: ["images"],
          allowsEditing: false,
          quality: 1,
          exif: false,
        })
      : await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ["images"],
          allowsMultipleSelection: true,
          selectionLimit: maxCount,
          orderedSelection: true,
          allowsEditing: false,
          quality: 1,
          exif: false,
        });
    if (result.canceled) return { attachments: [] };
    const assets = result.assets;
    let error = attachmentCountError(assets.length, maxCount);
    const accepted = assets.slice(0, maxCount);
    const targetBytes = imageTargetMaxBytes(input.limits);
    const attachments: DraftAttachment[] = [];
    for (const asset of accepted) {
      try {
        attachments.push(await imageDraft(asset, targetBytes));
      } catch (cause) {
        error ??= errorText(cause);
      }
    }
    return error === undefined ? { attachments } : { attachments, error };
  } catch (cause) {
    return { attachments: [], error: `选择图片失败：${errorText(cause)}` };
  }
}

/** Take one photo with the system camera and normalise it to JPEG. */
export function pickFromCamera(input: AttachmentPickInput): Promise<AttachmentPickResult> {
  return pickImages("camera", input);
}

/** Pick one or more photos from the system library (multiple selection). */
export function pickFromLibrary(input: AttachmentPickInput): Promise<AttachmentPickResult> {
  return pickImages("library", input);
}

/**
 * Normalizes a locally captured screenshot (already stored under `Paths.cache`)
 * through the standard JPEG size/dimension compression ladder so it enters the
 * composer attachment dock and uploads identically to camera/library images.
 */
export async function createScreenshotAttachment(
  source: { uri: string; width: number; height: number; name?: string },
  input: AttachmentPickInput,
): Promise<AttachmentPickResult> {
  const maxCount = effectiveMaxCount(input);
  if (maxCount <= 0) {
    discardTempFile(source.uri);
    return { attachments: [], error: attachmentCountError(1, 0) };
  }
  try {
    const targetBytes = imageTargetMaxBytes(input.limits);
    const encoded = await encodeImage(
      {
        uri: source.uri,
        width: source.width,
        height: source.height,
        fileName: source.name ?? null,
      } as ImagePicker.ImagePickerAsset,
      targetBytes,
    );
    if (encoded.uri !== source.uri) {
      discardTempFile(source.uri);
    }
    const fallbackName = `preview-${Date.now()}.jpg`;
    return {
      attachments: [
        {
          localId: makeAttachmentLocalId(),
          kind: "image",
          name: jpegNameFor(sanitizeDisplayName(source.name), fallbackName),
          mediaType: "image/jpeg",
          byteLength: encoded.byteLength,
          uri: encoded.uri,
          width: encoded.width,
          height: encoded.height,
        },
      ],
    };
  } catch (cause) {
    discardTempFile(source.uri);
    return { attachments: [], error: `处理预览截图失败：${errorText(cause)}` };
  }
}

/**
 * Pick arbitrary files through the system document picker.
 *
 * `expo-document-picker` is used instead of `File.pickFileAsync` because the
 * latter names a SAF document from the content URI (`image:393493`), which is
 * useless as a display name and as the DSH file leaf. DocumentPicker returns
 * the provider's `DISPLAY_NAME` and copies the bytes into the app cache
 * (`copyToCacheDirectory:true`), so `readAttachmentBytes` can read a plain
 * `file://` URI reliably.
 */
export async function pickFromFiles(input: AttachmentPickInput): Promise<AttachmentPickResult> {
  const maxCount = effectiveMaxCount(input);
  if (maxCount <= 0) {
    return { attachments: [], error: attachmentCountError(1, 0) };
  }
  try {
    const picked = await DocumentPicker.getDocumentAsync({
      multiple: true,
      copyToCacheDirectory: true,
      type: "*/*",
    });
    if (picked.canceled) return { attachments: [] };
    const files = picked.assets;
    let error = attachmentCountError(files.length, maxCount);
    const accepted = files.slice(0, maxCount);
    const attachments: DraftAttachment[] = [];
    for (const file of accepted) {
      const name = sanitizeDisplayName(file.name) ?? `file-${Date.now()}`;
      let byteLength = typeof file.size === "number" && Number.isSafeInteger(file.size) ? file.size : 0;
      if (byteLength <= 0) {
        try {
          byteLength = await measureFile(file.uri);
        } catch {
          error ??= `无法读取文件「${name}」的大小`;
          continue;
        }
      }
      if (!Number.isSafeInteger(byteLength) || byteLength <= 0) {
        error ??= `无法读取文件「${name}」的大小`;
        continue;
      }
      const sizeError = attachmentSizeError(byteLength, input.limits.maxBytes, "file");
      if (sizeError !== undefined) {
        error ??= sizeError;
        continue;
      }
      attachments.push({
        localId: makeAttachmentLocalId(),
        kind: "file",
        name,
        byteLength,
        uri: file.uri,
      });
    }
    return error === undefined ? { attachments } : { attachments, error };
  } catch (cause) {
    return { attachments: [], error: `选择文件失败：${errorText(cause)}` };
  }
}

/**
 * Materialize an in-memory UTF-8 text snippet as a cached `.txt` attachment
 * draft so oversized pastes upload through the standard `attachment/*` flow.
 */
export function createTextAttachment(
  text: string,
  input: AttachmentPickInput,
  options?: { name?: string },
): AttachmentPickResult {
  const maxCount = effectiveMaxCount(input);
  if (maxCount <= 0) {
    return { attachments: [], error: attachmentCountError(1, 0) };
  }
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= 0) {
    return { attachments: [], error: "粘贴内容为空，未生成文本附件" };
  }
  const sizeError = attachmentSizeError(bytes.length, input.limits.maxBytes, "file");
  if (sizeError !== undefined) {
    return { attachments: [], error: sizeError };
  }
  const localId = makeAttachmentLocalId();
  const name = sanitizeDisplayName(options?.name) ?? makePastedTextFilename();
  try {
    const file = new File(Paths.cache, `${localId}.txt`);
    file.create({ overwrite: true });
    file.write(bytes);
    return {
      attachments: [{
        localId,
        kind: "file",
        name,
        byteLength: bytes.length,
        uri: file.uri,
      }],
    };
  } catch {
    return { attachments: [], error: "无法将长文本保存为附件" };
  }
}

/** Keep the provider's display name usable as one path segment / DSH leaf. */
function sanitizeDisplayName(raw: string | null | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const base = raw.split(/[/\\]/).pop()?.replace(/[\u0000-\u001f\u007f]/g, "").trim() ?? "";
  if (base.length === 0) return undefined;
  return base.length > 200 ? base.slice(0, 200) : base;
}

/**
 * Read the exact bytes of a picked draft for upload.
 * Throws for a missing/deleted draft; the store turns that into a localized
 * send error and keeps the draft so the user can remove/re-pick it.
 */
export function isPickedAttachmentInCache(draft: DraftAttachment): boolean {
  try {
    if (draft.uri === undefined) return false;
    const root = decodeURIComponent(Paths.cache.uri).replace(/\/+$/, "") + "/";
    const uri = decodeURIComponent(draft.uri);
    return uri.startsWith(root) && !/[\\\u0000-\u001f\u007f?#]/.test(uri)
      && uri.slice(root.length).split("/").every(segment => segment !== "" && segment !== "." && segment !== "..");
  } catch { return false; }
}

export async function readPickedAttachmentBytes(draft: DraftAttachment): Promise<Uint8Array> {
  if (!isPickedAttachmentInCache(draft)) throw new Error(`请重新选择附件「${draft.name}」`);
  return readAttachmentBytes(draft);
}

export async function readAttachmentBytes(draft: DraftAttachment): Promise<Uint8Array> {
  if (draft.uri === undefined || draft.uri.length === 0) {
    throw new Error(`附件「${draft.name}」缺少本地文件，请重新选择`);
  }
  const file = new File(draft.uri);
  if (!file.exists) {
    throw new Error(`附件「${draft.name}」的本地文件已被清理，请重新选择`);
  }
  const bytes = await file.bytes();
  if (draft.byteLength > 0 && bytes.length !== draft.byteLength) {
    throw new Error(`附件「${draft.name}」内容大小发生变化，请重新选择后再发送`);
  }
  return bytes;
}
