/**
 * Composer strip for drafts that are uploading or already committed.
 * Picking stays with the caller; this view only shows progress and removal.
 */
import { Pressable, Text, View } from "react-native";
import type { AttachmentUploadState, DraftAttachment } from "../../attachments/types.ts";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

export function AttachmentDock({ drafts, uploads, disabled, onRemove }: {
  drafts: readonly DraftAttachment[];
  uploads: Readonly<Record<string, AttachmentUploadState | undefined>>;
  disabled?: boolean;
  onRemove: (localId: string) => void;
}) {
  const colors = useCodexColors();
  if (drafts.length === 0) return null;
  const muted = text(metrics.font.small, { color: colors.textSecondary });
  return <View style={{ gap: metrics.space.xs }}>
    {drafts.map((draft) => {
      const upload = uploads[draft.localId];
      const label = upload?.status === "failed" ? "上传失败" : draft.attachmentId !== undefined ? "已上传" : "上传中";
      return <View key={draft.localId} style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
        <Text style={[muted, { flex: 1 }]} numberOfLines={1}>{draft.name} · {label}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={`移除附件 ${draft.name}`} disabled={disabled} onPress={() => onRemove(draft.localId)}>
          <Text style={text(metrics.font.small, { color: colors.text })}>移除</Text>
        </Pressable>
      </View>;
    })}
  </View>;
}
