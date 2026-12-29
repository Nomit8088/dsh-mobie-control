import { useEffect, useRef, useState, type ComponentRef } from "react";
import { Image, Keyboard, Modal, Pressable, ScrollView, Text, View } from "react-native";
import { isPickedAttachmentInCache } from "../../attachments/picker.ts";
import type { AttachmentUploadState, DraftAttachment } from "../../attachments/types.ts";
import { screenEdges, useScreenInsets } from "../hooks/useScreenInsets.ts";
import { FileTypeBadge } from "./FileTypeBadge.tsx";
import { ClockIcon, CloseIcon, GalleryIcon, RefreshIcon } from "./icons.tsx";
import { BusyIndicator } from "./Motion.tsx";
import { ActionButton, Hint, text } from "./Primitives.tsx";
import { TopBar, TopBarBackButton, TopBarTitle } from "./TopBar.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export function NewSessionAttachments({ drafts, uploads, size, disabled, onRemove, onRetry }: {
  drafts: readonly DraftAttachment[];
  uploads: Readonly<Record<string, AttachmentUploadState | undefined>>;
  size: number;
  disabled: boolean;
  onRemove: (localId: string) => void;
  onRetry?: (() => void) | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const tray = useRef<ComponentRef<typeof ScrollView>>(null);
  const [previewId, setPreviewId] = useState<string>();
  const [missing, setMissing] = useState(false);
  const preview = drafts.find(item => item.localId === previewId && item.kind === "image" && isPickedAttachmentInCache(item));
  const activeIndex = drafts.findIndex(item => ["uploading", "failed"].includes(uploads[item.localId]?.status ?? ""));
  const gap = metrics.space.md;
  useEffect(() => {
    if (activeIndex >= 0) tray.current?.scrollTo({ x: activeIndex * (size + gap), animated: false });
  }, [activeIndex, size]);
  const close = () => setPreviewId(undefined);
  return <>
    <ScrollView ref={tray} horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false}
      style={{ height: size + 16, flexGrow: 0, flexShrink: 0 }} contentContainerStyle={{ gap, padding: metrics.space.sm }}>
      {drafts.map((item, index) => {
        const upload = uploads[item.localId];
        const failed = upload?.status === "failed";
        const uploading = upload?.status === "uploading";
        const waiting = activeIndex >= 0 && index > activeIndex && !upload;
        const label = failed ? "上传失败，重试并发送" : uploading ? `上传中 ${Math.round(upload.progress * 100)}%`
          : waiting ? "排队中" : upload?.status === "uploaded" ? "已上传" : "已选择，发送时上传";
        const image = item.kind === "image" && item.uri && isPickedAttachmentInCache(item);
        const open = failed ? onRetry : image ? () => { Keyboard.dismiss(); setMissing(false); setPreviewId(item.localId); } : undefined;
        return <View key={item.localId} style={{ width: size, height: size }}>
          <Pressable accessible accessibilityLabel={`${image && !failed ? "预览图片 " : ""}${item.name}，${label}`}
            accessibilityRole={uploading ? "progressbar" : open ? "button" : "text"}
            accessibilityLiveRegion={failed ? "polite" : "none"} disabled={disabled || !open} onPress={open}
            style={{ flex: 1, borderRadius: 12, overflow: "hidden", alignItems: "center", justifyContent: "center",
              backgroundColor: colors.bgSection, borderWidth: 1, borderColor: failed ? colors.danger : colors.border }}>
            {image ? <Image source={{ uri: item.uri }} resizeMode="cover" style={{ width: "100%", height: "100%" }} /> : <>
              {item.kind === "image" ? <GalleryIcon color={colors.textSecondary} /> : <FileTypeBadge name={item.name} size={24} />}
              <Text numberOfLines={1} ellipsizeMode="middle" style={text(fonts.micro, { color: colors.text, maxWidth: "92%" })}>{item.name}</Text>
            </>}
            {(waiting || uploading || failed) && <View style={{ position: "absolute", inset: 0, alignItems: "center", justifyContent: "center",
              backgroundColor: failed ? colors.dangerSoft : colors.bgPill, opacity: 0.89 }}>
              {failed ? <RefreshIcon color={colors.danger} size={22} /> : uploading ? <BusyIndicator size="small" color={colors.replyActionInk} /> :
                <ClockIcon color={colors.textSecondary} size={19} />}
            </View>}
          </Pressable>
          {!disabled && <Pressable accessibilityRole="button" accessibilityLabel={`移除附件 ${item.name}`} onPress={() => onRemove(item.localId)}
            hitSlop={6} style={{ position: "absolute", top: -8, right: -8, width: 32, height: 32, alignItems: "center", justifyContent: "center" }}>
            <View style={{ width: 22, height: 22, alignItems: "center", justifyContent: "center", borderRadius: 11,
              backgroundColor: colors.textSecondary, borderColor: colors.bg, borderWidth: 1 }}><CloseIcon size={12} color={colors.bg} /></View>
          </Pressable>}
        </View>;
      })}
    </ScrollView>
    {preview && <Modal visible statusBarTranslucent onRequestClose={close}>
      <View style={{ flex: 1, backgroundColor: colors.bg, ...screenEdges(insets), paddingBottom: insets.bottom }}>
        <TopBar>
          <TopBarBackButton close label="关闭预览" onPress={close} />
          <TopBarTitle title={preview.name} />
          <ActionButton size="sm" label="移除图片" disabled={disabled} onPress={() => { close(); onRemove(preview.localId); }} />
        </TopBar>
        {missing ? <Hint>无法预览图片，请移除后重新选择。</Hint> :
          <Image accessibilityLabel={preview.name} source={{ uri: preview.uri }} resizeMode="contain" style={{ flex: 1 }} onError={() => setMissing(true)} />}
      </View>
    </Modal>}
  </>;
}
