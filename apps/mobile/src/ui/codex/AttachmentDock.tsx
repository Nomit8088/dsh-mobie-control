import { Image, ScrollView, Text, View } from "react-native";
import type { AttachmentUploadState, DraftAttachment } from "../../attachments/types.ts";
import { ComposerIconButton } from "./Composer.tsx";
import { FileTypeBadge } from "./FileTypeBadge.tsx";
import { AlertCircleIcon, ClockIcon, CloseIcon, GalleryIcon, RefreshIcon, SuccessIcon, SyncIcon } from "./icons.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export function AttachmentDock({ drafts, uploads, disabled, onRemove, onRetry }: {
  drafts: readonly DraftAttachment[];
  uploads: Readonly<Record<string, AttachmentUploadState | undefined>>;
  disabled?: boolean;
  onRemove: (localId: string) => void;
  onRetry?: ((draft: DraftAttachment) => void) | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  if (drafts.length === 0) return null;
  return <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false}
    contentContainerStyle={{ gap: metrics.space.sm }}>
    {drafts.map((draft) => {
      const upload = uploads[draft.localId];
      const failed = upload?.status === "failed";
      const uploaded = upload?.status === "uploaded" || (!upload && draft.attachmentId !== undefined);
      const uploading = upload?.status === "uploading";
      const progress = uploading && Number.isFinite(upload.progress) ? Math.round(Math.min(1, Math.max(0, upload.progress)) * 100) : undefined;
      const label = failed ? "上传失败" : uploaded ? "已上传" : uploading ? progress == null ? "上传中" : `上传中 · ${progress}%` : "等待上传";
      const StatusIcon = failed ? AlertCircleIcon : uploaded ? SuccessIcon : uploading ? SyncIcon : ClockIcon;
      const ink = failed ? colors.danger : uploaded ? colors.online : colors.textSecondary;
      return <View key={draft.localId} style={{ minHeight: 56, flexDirection: "row", alignItems: "center", gap: metrics.space.xs,
        paddingLeft: metrics.space.sm, borderRadius: metrics.radius.card, borderWidth: 1, borderColor: failed ? colors.danger : colors.border, backgroundColor: colors.bgElevated }}>
        {draft.kind === "image" ? draft.uri ? <Image source={{ uri: draft.uri }} resizeMode="cover"
          style={{ width: 32, height: 32, borderRadius: 6, backgroundColor: colors.bgRow }} /> :
          <GalleryIcon color={colors.textSecondary} /> : <FileTypeBadge name={draft.name} mimeType={draft.mediaType} size={32} />}
        <View accessible accessibilityLabel={`${draft.name}，${label}`} accessibilityLiveRegion={failed || uploaded ? "polite" : "none"}
          accessibilityRole={uploading ? "progressbar" : "text"} accessibilityValue={progress == null ? undefined : { min: 0, now: progress, max: 100 }}
          style={{ maxWidth: 136, minWidth: 60, gap: 2, paddingVertical: 4 }}>
          <Text style={text(fonts.small, { color: colors.text })} numberOfLines={1} ellipsizeMode="middle">{draft.name}</Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <StatusIcon size={14} color={ink} />
            <Text style={text(fonts.tiny, { color: ink, flexShrink: 1 })}>{label}</Text>
          </View>
          {progress != null && <View style={{ height: 3, borderRadius: 2, backgroundColor: colors.bgPill }}>
            <View style={{ height: 3, width: `${progress}%`, borderRadius: 2, backgroundColor: colors.replyActionInk }} />
          </View>}
        </View>
        {failed && onRetry && <ComposerIconButton label={`重试上传 ${draft.name}`} disabled={disabled ?? false} onPress={() => onRetry(draft)}>
          <RefreshIcon size={18} color={colors.replyActionInk} />
        </ComposerIconButton>}
        <ComposerIconButton label={`移除附件 ${draft.name}`} disabled={disabled ?? false} onPress={() => onRemove(draft.localId)}>
          <CloseIcon color={colors.textSecondary} />
        </ComposerIconButton>
      </View>;
    })}
  </ScrollView>;
}
