import { Image, ScrollView, Text, View } from "react-native";
import type { AttachmentUploadState, DraftAttachment } from "../../attachments/types.ts";
import { ComposerIconButton } from "./Composer.tsx";
import { FileTypeBadge } from "./FileTypeBadge.tsx";
import { CloseIcon, GalleryIcon, RefreshIcon } from "./icons.tsx";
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
      const label = failed ? "上传失败" : draft.attachmentId !== undefined ? "已上传" :
        upload ? `上传中 · ${Math.round(upload.progress * 100)}%` : "等待上传";
      return <View key={draft.localId} style={{ minHeight: 52, flexDirection: "row", alignItems: "center", gap: metrics.space.xs,
        paddingLeft: metrics.space.sm, borderRadius: metrics.radius.card, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bgElevated }}>
        {draft.kind === "image" ? draft.uri ? <Image source={{ uri: draft.uri }} resizeMode="cover"
          style={{ width: 32, height: 32, borderRadius: 6, backgroundColor: colors.bgRow }} /> :
          <GalleryIcon color={colors.textSecondary} /> : <FileTypeBadge name={draft.name} mimeType={draft.mediaType} size={32} />}
        <View style={{ maxWidth: 136, minWidth: 60 }}>
          <Text style={text(fonts.small, { color: colors.text })} numberOfLines={1}>{draft.name}</Text>
          <Text style={text(fonts.tiny, { color: failed ? colors.danger : colors.textSecondary })}>{label}</Text>
        </View>
        {failed && onRetry && <ComposerIconButton label={`重试上传 ${draft.name}`} disabled={disabled ?? false} onPress={() => onRetry(draft)}>
          <RefreshIcon size={14} color={colors.textSecondary} />
        </ComposerIconButton>}
        <ComposerIconButton label={`移除附件 ${draft.name}`} disabled={disabled ?? false} onPress={() => onRemove(draft.localId)}>
          <CloseIcon color={colors.textSecondary} />
        </ComposerIconButton>
      </View>;
    })}
  </ScrollView>;
}
