/**
 * DeepSeek-app-style inline attachment UI for the composer block.
 *
 * {@link AttachmentDock} is the expanded menu (拍照 / 相册 / 文件, and 命令 when a session can open it)
 * rendered directly below the input capsule while the composer's `+` is
 * expanded (DeepSeek-mobile order: input → selected previews → cards).
 * {@link AttachmentTray} is the selected-attachment preview strip that stays
 * visible even after the dock closes, including per-draft upload progress.
 *
 * Everything is drawn with Views/no icon fonts and every pressable carries a
 * Chinese accessibility label; every Text resolves a palette ink colour.
 */
import type { ReactNode } from "react";
import { Image, Pressable, ScrollView, Text, View } from "react-native";

import type { AttachmentUploadState, DraftAttachment } from "../../attachments/types.ts";
import { CameraIcon, CloseIcon, FileIcon, GalleryIcon, SlashIcon } from "./icons.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

export type AttachmentDockSource = "camera" | "library" | "files";

const TILE_SIZE = 64;
const TILE_RADIUS = 12;
const PROGRESS_INSET = 6;
const PROGRESS_WIDTH = TILE_SIZE - PROGRESS_INSET * 2;

/** Expanded attachment menu: three equal tappable cards. */
export function AttachmentDock({
  busy = false,
  onPick,
  onCommand,
}: {
  /** A native picker is currently open; cards are disabled meanwhile. */
  busy?: boolean;
  onPick: (source: AttachmentDockSource) => void;
  /** Session composer only. Opens the host command and skill picker. */
  onCommand?: () => void;
}) {
  const colors = useCodexColors();
  const actions: ReadonlyArray<{
    source: AttachmentDockSource;
    label: string;
    accessibilityLabel: string;
    icon: ReactNode;
  }> = [
    { source: "camera", label: "拍照", accessibilityLabel: "拍照", icon: <CameraIcon size={22} color={colors.text} /> },
    { source: "library", label: "相册", accessibilityLabel: "从相册选择照片", icon: <GalleryIcon size={22} color={colors.text} /> },
    { source: "files", label: "文件", accessibilityLabel: "选择文件", icon: <FileIcon size={22} color={colors.text} /> },
  ];

  return (
    <View style={{ paddingHorizontal: metrics.space.lg, paddingTop: metrics.space.xs }}>
      <View style={{ flexDirection: "row", gap: metrics.space.md }}>
        {actions.map((action) => (
          <Pressable
            key={action.source}
            accessibilityRole="button"
            accessibilityLabel={action.accessibilityLabel}
            accessibilityState={{ disabled: busy, busy }}
            disabled={busy}
            onPress={() => onPick(action.source)}
            style={({ pressed }) => [
              {
                flex: 1,
                minHeight: 88,
                borderRadius: metrics.radius.card,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.bgRow,
                alignItems: "center",
                justifyContent: "center",
                gap: metrics.space.sm,
                opacity: busy ? 0.5 : 1,
              },
              pressed ? { opacity: 0.65 } : null,
            ]}
          >
            {action.icon}
            <Text style={text(metrics.font.small, { color: colors.text, weight: "500" })}>{action.label}</Text>
          </Pressable>
        ))}
      </View>
      {onCommand === undefined ? null : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="打开命令和技能"
          accessibilityState={{ disabled: busy, busy }}
          disabled={busy}
          onPress={onCommand}
          style={({ pressed }) => [
            {
              marginTop: metrics.space.md,
              minHeight: 64,
              borderRadius: metrics.radius.card,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.bgRow,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: metrics.space.sm,
              opacity: busy ? 0.5 : 1,
            },
            pressed ? { opacity: 0.65 } : null,
          ]}
        >
          <SlashIcon size={20} color={colors.text} />
          <Text style={text(metrics.font.small, { color: colors.text, weight: "500" })}>命令</Text>
        </Pressable>
      )}
      {busy ? (
        <Text style={text(metrics.font.micro, { color: colors.textTertiary, textAlign: "center", paddingTop: metrics.space.sm })}>
          正在打开选择器…
        </Text>
      ) : null}
    </View>
  );
}

/** Selected drafts: horizontal thumbnails + remove buttons + upload progress. */
export function AttachmentTray({
  attachments,
  uploads,
  maxCount,
  onRemove,
}: {
  attachments: readonly DraftAttachment[];
  uploads?: Record<string, AttachmentUploadState>;
  maxCount: number;
  onRemove: (localId: string) => void;
}) {
  const colors = useCodexColors();
  if (attachments.length === 0) return null;
  const atLimit = attachments.length >= maxCount;
  return (
    <View style={{ paddingHorizontal: metrics.space.lg, paddingTop: metrics.space.xs, gap: metrics.space.xs }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
        <Text style={text(metrics.font.micro, { color: colors.textSecondary })}>
          附件 {String(attachments.length)}/{String(maxCount)}
        </Text>
        {atLimit ? (
          <Text style={text(metrics.font.micro, { color: colors.warn })}>已达上限，请先移除一个附件</Text>
        ) : null}
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ gap: metrics.space.sm, paddingRight: metrics.space.xs }}
      >
        {attachments.map((attachment) => (
          <AttachmentTile
            key={attachment.localId}
            attachment={attachment}
            upload={uploads?.[attachment.localId]}
            onRemove={() => onRemove(attachment.localId)}
          />
        ))}
      </ScrollView>
    </View>
  );
}

function AttachmentTile({
  attachment,
  upload,
  onRemove,
}: {
  attachment: DraftAttachment;
  upload?: AttachmentUploadState;
  onRemove: () => void;
}) {
  const colors = useCodexColors();
  return (
    <View style={{ width: TILE_SIZE, height: TILE_SIZE }}>
      {attachment.kind === "image" && attachment.uri !== undefined ? (
        <Image
          source={{ uri: attachment.uri }}
          resizeMode="cover"
          style={{ width: TILE_SIZE, height: TILE_SIZE, borderRadius: TILE_RADIUS, backgroundColor: colors.bgRow }}
        />
      ) : (
        <View
          style={{
            width: TILE_SIZE,
            height: TILE_SIZE,
            borderRadius: TILE_RADIUS,
            backgroundColor: colors.bgRow,
            borderWidth: 1,
            borderColor: colors.border,
            alignItems: "center",
            justifyContent: "center",
            gap: 4,
            paddingHorizontal: metrics.space.xs,
          }}
        >
          {attachment.kind === "image" ? (
            <GalleryIcon size={20} color={colors.textSecondary} />
          ) : (
            <FileIcon size={20} color={colors.textSecondary} />
          )}
          <Text numberOfLines={1} ellipsizeMode="middle" style={text(metrics.font.micro, { color: colors.textTertiary, textAlign: "center" })}>
            {shortFileName(attachment.name)}
          </Text>
        </View>
      )}
      {upload === undefined || upload.status === "uploaded" ? null : <UploadOverlay upload={upload} />}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`移除附件 ${attachment.name}`}
        onPress={onRemove}
        hitSlop={8}
        style={({ pressed }) => [
          {
            position: "absolute",
            top: 2,
            right: 2,
            width: 20,
            height: 20,
            borderRadius: 10,
            backgroundColor: colors.bgElevated,
            borderWidth: 1,
            borderColor: colors.borderStrong,
            alignItems: "center",
            justifyContent: "center",
          },
          pressed ? { opacity: 0.6 } : null,
        ]}
      >
        <CloseIcon size={9} color={colors.text} />
      </Pressable>
    </View>
  );
}

/**
 * Upload state layered over a tile.
 *
 * The scrim is palette `bg` (black in dark, white in light) at low opacity, so
 * the label can keep using the palette's text colour in both themes. A
 * percentage + hairline progress bar means "still transferring"; a localized
 * failure label means the send will retry that upload.
 */
function UploadOverlay({ upload }: { upload: AttachmentUploadState }) {
  const colors = useCodexColors();
  const failed = upload.status === "failed";
  const percent = Math.round(Math.min(1, Math.max(0, upload.progress)) * 100);
  return (
    <View pointerEvents="none" style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}>
      <View style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, borderRadius: TILE_RADIUS, backgroundColor: colors.bg, opacity: 0.82 }} />
      <View style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center" }}>
        <Text style={text(metrics.font.micro, { color: failed ? colors.danger : colors.text, weight: "600" })}>
          {failed ? "上传失败" : `${String(percent)}%`}
        </Text>
        {failed ? null : (
          <View
            style={{
              position: "absolute",
              left: PROGRESS_INSET,
              bottom: PROGRESS_INSET,
              width: PROGRESS_WIDTH,
              height: 3,
              borderRadius: 2,
              backgroundColor: colors.border,
              overflow: "hidden",
            }}
          >
            <View
              style={{
                width: Math.round((PROGRESS_WIDTH * percent) / 100),
                height: 3,
                borderRadius: 2,
                backgroundColor: colors.text,
              }}
            />
          </View>
        )}
      </View>
    </View>
  );
}

/** Compact filename: keep a short stem plus the extension so files differ. */
function shortFileName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0) return "文件";
  const dot = trimmed.lastIndexOf(".");
  const stem = dot > 0 ? trimmed.slice(0, dot) : trimmed;
  const extension = dot > 0 ? trimmed.slice(dot) : "";
  const shortStem = stem.length > 7 ? `${stem.slice(0, 6)}…` : stem;
  return `${shortStem}${extension}`;
}
