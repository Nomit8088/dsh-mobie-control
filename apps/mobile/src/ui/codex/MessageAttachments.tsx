/** Durable user-message attachments. Bytes arrive only through the scoped loader. */
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Image, Modal, Pressable, Text, View, useWindowDimensions } from "react-native";
import type { ChatAttachmentView } from "../../contracts/chat.ts";
import { attachmentIdentity, attachmentPresentation, isImageDataUri, thumbnailSize, type AttachmentFamily } from "../../attachments/presentation.ts";
import { CloseIcon, FileIcon, GalleryIcon, RefreshIcon } from "./icons.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

export interface MessageAttachmentsProps {
  attachments: readonly ChatAttachmentView[];
  /** Loads only an attachment in the caller's current message/session scope. */
  loadImage?: (attachment: ChatAttachmentView, signal?: AbortSignal) => Promise<string>;
  /** Include host binding and session identity; a change releases displayed bytes. */
  attachmentScope?: string;
}
export function MessageAttachments({ attachments, loadImage, attachmentScope }: MessageAttachmentsProps) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm, maxWidth: "100%", alignItems: "flex-start" }}>
      {attachments.map((attachment, index) => attachment.kind === "image" ? (
        <MessageImage key={`${attachmentIdentity(attachment, attachmentScope)}:${index}`} attachment={attachment} loadImage={loadImage} attachmentScope={attachmentScope} compact={attachments.length > 1} />
      ) : <MessageFile key={`${attachmentIdentity(attachment, attachmentScope)}:${index}`} attachment={attachment} />)}
    </View>
  );
}

type ImageRequest = { identity: string; loader: MessageAttachmentsProps["loadImage"]; attempt: number };
type ImageState = ImageRequest & { status: "loading" | "ready" | "error"; uri?: string };
function MessageImage({ attachment, loadImage, attachmentScope, compact = false }: Omit<MessageAttachmentsProps, "attachments"> & { attachment: ChatAttachmentView; compact?: boolean }) {
  const colors = useCodexColors();
  const { width, height } = useWindowDimensions();
  const presentation = attachmentPresentation(attachment);
  const identity = attachmentIdentity(attachment, attachmentScope);
  const canLoad = loadImage !== undefined && typeof attachment.attachmentId === "string" && attachment.attachmentId.length > 0;
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<ImageState | null>(null);
  const [viewer, setViewer] = useState<string | null>(null);
  const mounted = useRef(false);
  const latest = useRef<ImageRequest>({ identity, loader: loadImage, attempt });
  latest.current = { identity, loader: loadImage, attempt };
  const requestCurrent = (): boolean => mounted.current && latest.current.identity === identity && latest.current.loader === loadImage && latest.current.attempt === attempt;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setViewer(null);
    if (!canLoad) { setState(null); return; }
    const request = { identity, loader: loadImage, attempt };
    setState({ ...request, status: "loading" });
    void Promise.resolve().then(() => {
      if (cancelled || !requestCurrent()) return undefined;
      return loadImage!(attachment, controller.signal);
    }).then(uri => {
      if (cancelled || !requestCurrent()) return;
      if (!isImageDataUri(uri)) throw new Error("invalid image data");
      setState({ ...request, status: "ready", uri });
    }).catch(() => {
      if (!cancelled && requestCurrent()) setState({ ...request, status: "error" });
    });
    return () => { cancelled = true; controller.abort(); };
  }, [identity, loadImage, attempt, canLoad]);
  // React commits effects after painting: exclude the old request immediately,
  // so a binding/session change cannot flash an old thumbnail or full-screen image.
  const current = state !== null && state.identity === identity && state.loader === loadImage && state.attempt === attempt ? state : null;
  const uri = current?.status === "ready" ? current.uri : undefined;
  const failed = current?.status === "error";
  function closeViewer(): void {
    if (requestCurrent()) setViewer(null);
  }
  function imageFailed(): void {
    if (!requestCurrent()) return;
    setViewer(null);
    setState({ identity, loader: loadImage, attempt, status: "error" });
  }
  const availableWidth = Math.max(80, width * 0.86 - 64);
  const size = compact ? { width: Math.min(96, availableWidth), height: Math.min(96, availableWidth) } : thumbnailSize(attachment, Math.min(224, availableWidth), 240);
  const tileWidth = Math.min(availableWidth, Math.max(100, size.width));
  const metadata = (
    <View style={{ gap: 3, paddingHorizontal: metrics.space.sm, paddingVertical: metrics.space.sm }}>
      <Text numberOfLines={2} style={text(metrics.font.small, { color: colors.text, weight: "600" })}>{attachment.name || "图片附件"}</Text>
      <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>{presentation.metadata}</Text>
    </View>
  );
  return (
    <View style={{ width: tileWidth, maxWidth: "100%", borderRadius: 12, borderWidth: 1, borderColor: colors.border, overflow: "hidden", backgroundColor: colors.bgRow }}>
      {uri === undefined ? (
        <View style={{ width: "100%", height: Math.max(64, size.height), alignItems: "center", justifyContent: "center", gap: metrics.space.sm }}
          accessibilityLabel={`${attachment.name || "图片"}，${!canLoad ? "暂无图片预览" : failed ? "图片加载失败" : "正在加载图片"}`} accessibilityLiveRegion="polite">
          {canLoad && !failed ? <ActivityIndicator size="small" color={colors.textSecondary} /> : <GalleryIcon size={26} color={colors.textTertiary} />}
          <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>{!canLoad ? "暂无图片预览" : failed ? "图片加载失败" : "正在加载图片…"}</Text>
          {canLoad && failed ? (
            <Pressable accessibilityRole="button" accessibilityLabel={`重试加载图片 ${attachment.name}`} onPress={() => { if (requestCurrent()) setAttempt(value => value + 1); }}
              hitSlop={6} style={{ minHeight: 44, paddingHorizontal: metrics.space.md, flexDirection: "row", alignItems: "center", gap: 6 }}>
              <RefreshIcon size={14} color={colors.textSecondary} /><Text style={text(metrics.font.small, { color: colors.textSecondary })}>重试</Text>
            </Pressable>
          ) : null}
        </View>
      ) : (
        <Pressable accessibilityRole="button" accessibilityLabel={`查看大图 ${attachment.name}`} accessibilityHint="打开图片预览，可使用关闭按钮返回"
          onPress={() => { if (requestCurrent()) setViewer(identity); }} style={{ alignItems: "center" }}>
          <Image source={{ uri }} resizeMode={compact ? "cover" : "contain"} accessibilityLabel={`图片 ${attachment.name}`} onError={imageFailed}
            style={{ width: size.width, height: size.height, maxWidth: "100%", backgroundColor: colors.bgRow }} />
        </Pressable>
      )}
      {metadata}
      {viewer === identity && uri !== undefined ? (
        <Modal visible transparent animationType="fade" onRequestClose={closeViewer} accessibilityViewIsModal>
          <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.94)", paddingTop: 48, paddingBottom: 32, paddingHorizontal: metrics.space.lg }} accessibilityViewIsModal>
            <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md }}>
              <Text numberOfLines={2} style={text(metrics.font.body, { color: "#ffffff", weight: "600", flex: 1 })}>{attachment.name || "图片预览"}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="关闭图片预览" onPress={closeViewer}
                style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}><CloseIcon size={18} color="#ffffff" /></Pressable>
            </View>
            <Image source={{ uri }} resizeMode="contain" accessibilityLabel={`大图 ${attachment.name}`} onError={imageFailed}
              style={{ width: "100%", height: Math.max(100, height - 180), flex: 1 }} />
            <Text style={text(metrics.font.small, { color: "#d4d4d8", textAlign: "center" })}>{presentation.metadata}</Text>
          </View>
        </Modal>
      ) : null}
    </View>
  );
}

function FileTypeMark({ family, color }: { family: AttachmentFamily; color: string }) {
  if (family === "image") return <GalleryIcon size={22} color={color} />;
  if (family === "code") return <Text style={text(17, { color: color, weight: "700" })}>{"</>"}</Text>;
  if (family === "spreadsheet") return <View style={{ width: 22, height: 23, borderWidth: 1.5, borderColor: color, borderRadius: 2 }}>
    {[6, 13].map(top => <View key={top} style={{ position: "absolute", left: 0, right: 0, top, height: 1, backgroundColor: color }} />)}
    <View style={{ position: "absolute", top: 0, bottom: 0, left: 7, width: 1, backgroundColor: color }} />
    <View style={{ position: "absolute", top: 0, bottom: 0, left: 14, width: 1, backgroundColor: color }} />
  </View>;
  if (family === "slides") return <View style={{ width: 24, height: 24, alignItems: "center" }}>
    <View style={{ width: 24, height: 16, borderWidth: 1.5, borderColor: color, borderRadius: 2, padding: 3 }}><View style={{ width: 10, height: 2, backgroundColor: color }} /></View>
    <View style={{ width: 1.5, height: 5, backgroundColor: color }} /><View style={{ width: 12, height: 1.5, backgroundColor: color }} />
  </View>;
  if (family === "video") return <View style={{ width: 25, height: 19, borderWidth: 1.5, borderColor: color, borderRadius: 3, alignItems: "center", justifyContent: "center" }}>
    <View style={{ width: 0, height: 0, borderLeftWidth: 7, borderTopWidth: 5, borderBottomWidth: 5, borderLeftColor: color, borderTopColor: "transparent", borderBottomColor: "transparent", marginLeft: 2 }} />
  </View>;
  if (family === "audio") return <View style={{ width: 24, height: 24 }}>
    <View style={{ position: "absolute", left: 8, top: 1, width: 2, height: 16, backgroundColor: color }} />
    <View style={{ position: "absolute", left: 19, top: 3, width: 2, height: 17, backgroundColor: color }} />
    <View style={{ position: "absolute", left: 8, top: 2, width: 13, height: 2, backgroundColor: color, transform: [{ rotate: "10deg" }] }} />
    <View style={{ position: "absolute", left: 1, top: 14, width: 9, height: 6, borderRadius: 4, backgroundColor: color }} />
    <View style={{ position: "absolute", left: 12, top: 17, width: 9, height: 6, borderRadius: 4, backgroundColor: color }} />
  </View>;
  if (family === "archive") return <View style={{ width: 20, height: 25, borderWidth: 1.5, borderColor: color, borderRadius: 3, alignItems: "center", gap: 2, paddingTop: 2 }}>
    {[0, 1, 2, 3].map(index => <View key={index} style={{ width: 5, height: 2, backgroundColor: color, marginLeft: index % 2 === 0 ? -2 : 2 }} />)}
    <View style={{ width: 6, height: 5, borderWidth: 1, borderColor: color, borderRadius: 1 }} />
  </View>;
  if (family === "document" || family === "text" || family === "pdf") return <View style={{ width: 20, height: 25, borderWidth: 1.5, borderColor: color, borderRadius: 2, gap: 3, padding: 4 }}>
    <View style={{ height: family === "pdf" ? 4 : 2, width: family === "text" ? 8 : 10, backgroundColor: color }} />
    <View style={{ height: 1.5, width: 10, backgroundColor: color }} />
    <View style={{ height: 1.5, width: family === "document" ? 7 : 10, backgroundColor: color }} />
  </View>;
  return <FileIcon size={22} color={color} />;
}

function MessageFile({ attachment }: { attachment: ChatAttachmentView }) {
  const colors = useCodexColors();
  const { width } = useWindowDimensions();
  const presentation = attachmentPresentation(attachment);
  return (
    <View accessible accessibilityLabel={`${attachment.name || "文件附件"}，${presentation.metadata}`}
      style={{ width: Math.min(280, Math.max(100, width * 0.86 - 64)), maxWidth: "100%", flexDirection: "row", alignItems: "center", gap: metrics.space.sm,
        padding: metrics.space.sm, borderWidth: 1, borderColor: colors.border, borderRadius: 10, backgroundColor: colors.bgRow }}>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
        style={{ width: 42, minHeight: 48, alignItems: "center", justifyContent: "center", gap: 3, borderRadius: 7, backgroundColor: colors.accentSoft }}>
        <FileTypeMark family={presentation.family} color={colors.textSecondary} />
        <Text style={text(9, { color: colors.textSecondary, weight: "700" })}>{presentation.badge}</Text>
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        <Text numberOfLines={2} style={text(metrics.font.small, { color: colors.text, weight: "600" })}>{attachment.name || "文件附件"}</Text>
        <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>{presentation.metadata}</Text>
      </View>
    </View>
  );
}
