/**
 * Shared user-message attachment cards & image thumbnail grid used by both
 * DSH workbench chats (`ChatRows.tsx`) and App Bot chats (`ChatBubbles.tsx`).
 *
 * Pure presentation layer: no store imports, no RPC calls. Thumbnail loading
 * is injected through the optional {@link ThumbnailSourceReader} contract.
 */
import { useEffect, useSyncExternalStore } from "react";
import { Image, Pressable, Text, View } from "react-native";
import { BusyIndicator } from "./Motion.tsx";

import {
  IDLE_THUMBNAIL_STATE,
  IMAGE_THUMBNAIL_DEFAULTS,
  isSafeThumbnailImageMimeType,
  LOADING_THUMBNAIL_STATE,
  type ThumbnailSourceReader,
  type ThumbnailState,
} from "../../attachments/image-thumbnail-cache.ts";
import { classifyAttachmentIcon } from "./file-icon-kind.ts";
import { FileTypeBadge } from "./FileTypeBadge.tsx";
import { ChevronRightIcon, GalleryIcon } from "./icons.tsx";
import { measurePreviewSource } from "./preview-origin.ts";
import { text } from "./Primitives.tsx";
import { formatByteSize } from "./session-progress.ts";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export interface MessageAttachmentItem {
  readonly key: string;
  readonly kind: "image" | "file";
  readonly name: string;
  readonly attachmentId?: string | undefined;
  readonly mimeType?: string | undefined;
  readonly ext?: string | undefined;
  readonly bytes?: number | undefined;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  readonly canPreview?: boolean | undefined;
  /** Optional static thumbnail state (used when no reactive reader is attached, e.g. Bot local RAM cache). */
  readonly thumbnail?: ThumbnailState | undefined;
  readonly statusLabel?: string | undefined;
}

const SINGLE_MAX_WIDTH = 220;
const SINGLE_MIN_WIDTH = 148;
const SINGLE_MAX_HEIGHT = 240;
const SINGLE_MIN_HEIGHT = 120;
const GRID_TILE_SIZE = 104;
const GRID_GAP = 6;
const NO_SUBSCRIBE = () => () => {};
const READ_IDLE = () => IDLE_THUMBNAIL_STATE;

function isThumbnailEligible(item: MessageAttachmentItem): boolean {
  if (item.mimeType !== undefined && !isSafeThumbnailImageMimeType(item.mimeType)) return false;
  if (typeof item.bytes === "number" && item.bytes > IMAGE_THUMBNAIL_DEFAULTS.maxSingleBytes) return false;
  return true;
}

/** Pure layout helper computing rounded thumbnail dimensions for single or grid images. */
export function imageTileDimensions(
  width: number | undefined,
  height: number | undefined,
  isGrid: boolean,
): { readonly width: number; readonly height: number } {
  if (isGrid) return { width: GRID_TILE_SIZE, height: GRID_TILE_SIZE };
  if (
    typeof width === "number" &&
    typeof height === "number" &&
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0
  ) {
    const ratio = width / height;
    if (ratio >= 1) {
      const targetWidth = SINGLE_MAX_WIDTH;
      const targetHeight = Math.round(Math.min(SINGLE_MAX_HEIGHT, Math.max(SINGLE_MIN_HEIGHT, targetWidth / ratio)));
      return { width: targetWidth, height: targetHeight };
    }
    const targetHeight = SINGLE_MAX_HEIGHT;
    const targetWidth = Math.round(Math.min(SINGLE_MAX_WIDTH, Math.max(SINGLE_MIN_WIDTH, targetHeight * ratio)));
    return { width: targetWidth, height: targetHeight };
  }
  return { width: 176, height: 128 };
}

/** Pure helper building honest metadata lines without falsely advertising unavailable preview. */
export function attachmentMetaLine(
  item: MessageAttachmentItem,
  state: ThumbnailState,
  options?: { readonly isImage?: boolean; readonly typeLabel?: string },
): string {
  const isImage = options?.isImage ?? item.kind === "image";
  const parts: string[] = [];
  if (!isImage && options?.typeLabel) {
    parts.push(options.typeLabel);
  }
  if (
    typeof item.width === "number" &&
    typeof item.height === "number" &&
    item.width > 0 &&
    item.height > 0
  ) {
    parts.push(`${item.width}×${item.height}`);
  }
  if (typeof item.bytes === "number" && item.bytes > 0) {
    parts.push(formatByteSize(item.bytes));
  }
  if (item.statusLabel) {
    parts.push(item.statusLabel);
  } else if (item.canPreview) {
    if (state.status === "error") parts.push("加载失败 · 点按重试");
    else if (state.status === "loading") parts.push("正在加载缩略图");
    else parts.push("点击预览");
  }
  return parts.join(" · ");
}

function isImageItem(item: MessageAttachmentItem): boolean {
  if (item.kind === "image") return true;
  return classifyAttachmentIcon({
    name: item.name,
    ext: item.ext,
    mimeType: item.mimeType,
    kind: item.kind,
  }).kind === "image";
}

function useThumbnailState(
  item: MessageAttachmentItem,
  reader: ThumbnailSourceReader | undefined,
): ThumbnailState {
  const canFetch = reader?.canFetch === true;
  const eligible = isThumbnailEligible(item);
  const attachmentId = item.attachmentId && (canFetch ? item.canPreview && eligible : true) ? item.attachmentId : undefined;
  const shouldUseReader = Boolean(reader && attachmentId && !item.thumbnail);
  const snapshot = useSyncExternalStore(
    shouldUseReader && reader ? reader.subscribe : NO_SUBSCRIBE,
    shouldUseReader && reader && attachmentId ? () => reader.get(attachmentId) : READ_IDLE,
  );
  useEffect(() => {
    if (shouldUseReader && canFetch && reader && attachmentId) {
      reader.request(attachmentId);
    }
  }, [shouldUseReader, canFetch, reader, attachmentId]);
  if (item.thumbnail) return item.thumbnail;
  if (!shouldUseReader) return IDLE_THUMBNAIL_STATE;
  // Avoid 56dp card -> 120-240dp tile jump on initial render before request effect runs.
  if (canFetch && snapshot.status === "idle") return LOADING_THUMBNAIL_STATE;
  return snapshot;
}

function AttachmentFileCard({
  item,
  state,
  isImage,
  onPress,
  onRetry,
}: {
  item: MessageAttachmentItem;
  state: ThumbnailState;
  isImage: boolean;
  onPress?: ((item: MessageAttachmentItem) => void) | undefined;
  onRetry?: ((item: MessageAttachmentItem) => void) | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const classified = classifyAttachmentIcon({
    name: item.name,
    ext: item.ext,
    mimeType: item.mimeType,
    kind: isImage ? "image" : item.kind,
  });
  const meta = attachmentMetaLine(item, state, { isImage, typeLabel: classified.label });
  const isError = state.status === "error";
  const interactive = Boolean((isError && onRetry) || (item.canPreview && onPress));
  const handlePress = () => {
    if (isError && onRetry) {
      onRetry(item);
      return;
    }
    if (item.canPreview && onPress) onPress(item);
  };
  const accessibilityLabel = interactive
    ? `${isError ? "重试加载图片" : isImage ? "预览图片" : "打开附件"} ${item.name}${meta ? `，${meta}` : ""}`
    : `${classified.label}附件 ${item.name}${meta ? `，${meta}` : ""}`;

  const body = (
    <>
      <FileTypeBadge
        name={item.name}
        ext={item.ext}
        mimeType={item.mimeType}
        kind={isImage ? "image" : classified.kind}
        size={38}
      />
      <View style={{ flexShrink: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "600" })}>
          {item.name}
        </Text>
        {meta ? (
          <Text
            numberOfLines={1}
            style={text(fonts.micro, { color: isError && item.canPreview ? colors.danger : colors.textSecondary })}
          >
            {meta}
          </Text>
        ) : null}
      </View>
      {interactive ? <ChevronRightIcon size={12} color={colors.textTertiary} /> : null}
    </>
  );

  if (!interactive) {
    return (
      <View
        accessibilityRole="text"
        accessibilityLabel={accessibilityLabel}
        style={{
          minHeight: 56,
          maxWidth: "100%",
          flexDirection: "row",
          alignItems: "center",
          gap: metrics.space.sm + 2,
          paddingHorizontal: metrics.space.md,
          paddingVertical: metrics.space.sm + 2,
          borderRadius: metrics.radius.card,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.bgElevated,
        }}
      >
        {body}
      </View>
    );
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={isError ? "重新尝试加载图片缩略图" : "打开全屏预览"}
      onPressIn={isError ? undefined : measurePreviewSource}
      onPress={handlePress}
      style={({ pressed }) => ({
        minHeight: 56,
        minWidth: 44,
        maxWidth: "100%",
        flexDirection: "row",
        alignItems: "center",
        gap: metrics.space.sm + 2,
        paddingHorizontal: metrics.space.md,
        paddingVertical: metrics.space.sm + 2,
        borderRadius: metrics.radius.card,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: pressed ? colors.bgPill : colors.bgElevated,
      })}
    >
      {body}
    </Pressable>
  );
}

function AttachmentImageTile({
  item,
  isGrid,
  reader,
  onPress,
}: {
  item: MessageAttachmentItem;
  isGrid: boolean;
  reader?: ThumbnailSourceReader | undefined;
  onPress?: ((item: MessageAttachmentItem) => void) | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const state = useThumbnailState(item, reader);
  const hasReadyThumb = state.status === "ready";
  const isLoading = state.status === "loading";
  const canFetch = reader?.canFetch === true;
  // Read-only RAM cache readers (Bot) lose preview capability once evicted.
  const effectiveCanPreview = Boolean(
    item.canPreview && (hasReadyThumb || !reader || (canFetch && item.attachmentId)),
  );
  const effectiveItem = effectiveCanPreview === Boolean(item.canPreview)
    ? item
    : { ...item, canPreview: effectiveCanPreview };

  if (!hasReadyThumb && !isLoading) {
    const canRetry = Boolean(canFetch && reader && item.attachmentId && effectiveCanPreview && isThumbnailEligible(item));
    return (
      <AttachmentFileCard
        item={effectiveItem}
        state={state}
        isImage
        onPress={effectiveCanPreview ? onPress : undefined}
        onRetry={canRetry ? (target) => reader!.retry(target.attachmentId!) : undefined}
      />
    );
  }

  const resolvedWidth = state.status === "ready" ? (state.width ?? item.width) : item.width;
  const resolvedHeight = state.status === "ready" ? (state.height ?? item.height) : item.height;
  const dims = imageTileDimensions(resolvedWidth, resolvedHeight, isGrid);
  const meta = attachmentMetaLine(
    resolvedWidth && resolvedHeight ? { ...effectiveItem, width: resolvedWidth, height: resolvedHeight } : effectiveItem,
    state,
    { isImage: true },
  );
  const interactive = Boolean(effectiveCanPreview && onPress);
  const compactMeta = typeof item.bytes === "number" && item.bytes > 0 ? formatByteSize(item.bytes) : "预览";
  const label = `${interactive ? "预览图片" : "图片附件"} ${item.name}${meta ? `，${meta}` : ""}`;

  const content = (
    <View
      style={{
        width: dims.width,
        maxWidth: "100%",
        height: dims.height,
        borderRadius: metrics.radius.card,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.bgRow,
        overflow: "hidden",
      }}
    >
      {state.status === "ready" ? (
        <Image
          source={{ uri: state.uri }}
          resizeMode="cover"
          accessibilityIgnoresInvertColors
          style={{ width: "100%", height: "100%" }}
        />
      ) : (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: metrics.space.xs }}>
          <GalleryIcon size={20} color={colors.textTertiary} />
          <BusyIndicator size="small" color={colors.textSecondary} />
        </View>
      )}
      <View
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          paddingHorizontal: isGrid ? metrics.space.xs + 2 : metrics.space.sm + 2,
          paddingVertical: isGrid ? 4 : metrics.space.xs + 2,
          backgroundColor: "rgba(0, 0, 0, 0.58)",
          gap: 1,
        }}
      >
        {isGrid ? (
          <Text numberOfLines={1} style={text(fonts.micro, { color: "#FFFFFF", weight: "600" })}>
            {isLoading ? "加载中…" : compactMeta}
          </Text>
        ) : (
          <>
            <Text numberOfLines={1} style={text(fonts.micro, { color: "#FFFFFF", weight: "600" })}>
              {item.name}
            </Text>
            {meta ? (
              <Text numberOfLines={1} style={text(fonts.micro, { color: "#E4E4E7" })}>
                {meta}
              </Text>
            ) : null}
          </>
        )}
      </View>
    </View>
  );

  if (!interactive) {
    return (
      <View accessibilityRole="image" accessibilityLabel={label}>
        {content}
      </View>
    );
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint="打开全屏预览"
      onPressIn={measurePreviewSource}
      onPress={() => onPress?.(item)}
      style={({ pressed }) => ({
        minWidth: 44,
        minHeight: 44,
        maxWidth: "100%",
        borderRadius: metrics.radius.card,
        opacity: pressed ? 0.85 : 1,
      })}
    >
      {content}
    </Pressable>
  );
}

/** Renders a message's image grid (if any) and typed file cards above the text bubble. */
export function MessageAttachmentGroup({
  items,
  align = "end",
  thumbnailReader,
  onPressItem,
}: {
  readonly items: readonly MessageAttachmentItem[];
  readonly align?: "start" | "end";
  readonly thumbnailReader?: ThumbnailSourceReader | undefined;
  readonly onPressItem?: ((item: MessageAttachmentItem) => void) | undefined;
}) {
  if (items.length === 0) return null;
  const images = items.filter(isImageItem);
  const files = items.filter(item => !isImageItem(item));
  const useGrid = images.length > 1;
  const flexAlign = align === "end" ? "flex-end" : "flex-start";

  return (
    <View style={{ alignItems: flexAlign, gap: metrics.space.xs, maxWidth: "100%" }}>
      {images.length > 0 ? (
        <View
          style={{
            flexDirection: useGrid ? "row" : "column",
            flexWrap: useGrid ? "wrap" : "nowrap",
            justifyContent: flexAlign,
            gap: GRID_GAP,
            maxWidth: useGrid ? GRID_TILE_SIZE * 2 + GRID_GAP + 2 : "100%",
          }}
        >
          {images.map(item => (
            <AttachmentImageTile
              key={item.key}
              item={item}
              isGrid={useGrid}
              reader={thumbnailReader}
              onPress={onPressItem}
            />
          ))}
        </View>
      ) : null}
      {files.map(item => (
        <AttachmentFileCard
          key={item.key}
          item={item}
          state={IDLE_THUMBNAIL_STATE}
          isImage={false}
          onPress={onPressItem}
        />
      ))}
    </View>
  );
}
