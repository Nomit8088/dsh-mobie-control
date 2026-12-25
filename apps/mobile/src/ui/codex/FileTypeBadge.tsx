import type { ReactNode } from "react";
import { Text, View, type StyleProp, type ViewStyle } from "react-native";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { classifyAttachmentIcon, classifyFileIcon, classifyToolKind, type FileIconKind } from "./file-icon-kind.ts";
import {
  FileIcon,
  GalleryIcon,
  GearIcon,
  GlobeIcon,
  SearchIcon,
  SparkIcon,
  TerminalPromptIcon,
} from "./icons.tsx";
import { text } from "./Primitives.tsx";
import { useCodexColors } from "./tokens.ts";

export type CardIconTone = "neutral" | "accent" | "blue" | "green" | "amber" | "red" | "purple" | "cyan";

export function CardIconTile({
  size = 38,
  tone = "neutral",
  children,
  style,
}: {
  size?: number;
  tone?: CardIconTone;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const colors = useCodexColors();
  const { resolvedScheme } = useTheme();
  const dark = resolvedScheme === "dark";

  const surface: Record<CardIconTone, { bg: string; border: string }> = dark
    ? {
        neutral: { bg: "#1A1A20", border: colors.border },
        accent: { bg: "#202028", border: colors.borderStrong },
        blue: { bg: "#131D2E", border: "#1E3A5F" },
        green: { bg: "#0D2418", border: "#174A2E" },
        amber: { bg: "#281D0D", border: "#4D3514" },
        red: { bg: "#291214", border: "#522125" },
        purple: { bg: "#1E162B", border: "#3B2859" },
        cyan: { bg: "#0E2229", border: "#164656" },
      }
    : {
        neutral: { bg: "#FFFFFF", border: colors.border },
        accent: { bg: "#F4F4F6", border: colors.borderStrong },
        blue: { bg: "#EFF6FF", border: "#DBEAFE" },
        green: { bg: "#ECFDF5", border: "#D1FAE5" },
        amber: { bg: "#FFFBEB", border: "#FDE68A" },
        red: { bg: "#FEF2F2", border: "#FECACA" },
        purple: { bg: "#F5F3FF", border: "#DDD6FE" },
        cyan: { bg: "#ECFEFF", border: "#CFFAFE" },
      };

  const chosen = surface[tone];
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      style={[
        {
          width: size,
          height: size,
          borderRadius: Math.round(size * 0.28),
          borderWidth: 1,
          borderColor: chosen.border,
          backgroundColor: chosen.bg,
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

const FILE_COLORS: Record<FileIconKind, { doc: string; ear: string; tone: CardIconTone }> = {
  markdown: { doc: "#2563EB", ear: "#93C5FD", tone: "blue" },
  html: { doc: "#2563EB", ear: "#93C5FD", tone: "blue" },
  code: { doc: "#3B82F6", ear: "#BFDBFE", tone: "blue" },
  sheet: { doc: "#16A34A", ear: "#86EFAC", tone: "green" },
  doc: { doc: "#1D4ED8", ear: "#93C5FD", tone: "blue" },
  ppt: { doc: "#EA580C", ear: "#FDBA74", tone: "amber" },
  pdf: { doc: "#DC2626", ear: "#FCA5A5", tone: "red" },
  image: { doc: "#0891B2", ear: "#A5F3FC", tone: "cyan" },
  audio: { doc: "#7C3AED", ear: "#DDD6FE", tone: "purple" },
  video: { doc: "#E11D48", ear: "#FDA4AF", tone: "red" },
  archive: { doc: "#D97706", ear: "#FDE68A", tone: "amber" },
  log: { doc: "#6B7280", ear: "#D4D4D8", tone: "neutral" },
  file: { doc: "#9CA3AF", ear: "#D4D4D8", tone: "neutral" },
};

const EXPLICIT_KIND_BADGES: Record<FileIconKind, string> = {
  code: "</>",
  markdown: "MD",
  pdf: "PDF",
  sheet: "XLS",
  doc: "DOC",
  ppt: "PPT",
  image: "IMG",
  audio: "AUD",
  video: "VID",
  html: "HTML",
  archive: "ZIP",
  log: "",
  file: "",
};

export function FileTypeBadge({
  name,
  ext,
  mimeType,
  kind: explicitKind,
  size = 38,
}: {
  name: string;
  ext?: string | undefined;
  mimeType?: string | undefined;
  kind?: FileIconKind | undefined;
  size?: number;
}) {
  const { resolvedScheme } = useTheme();
  const classified = mimeType ? classifyAttachmentIcon({ name, ext, mimeType }) : classifyFileIcon(name, ext);
  const kind = explicitKind ?? classified.kind;
  const badge = explicitKind ? EXPLICIT_KIND_BADGES[explicitKind] : classified.badge;

  const palette = FILE_COLORS[kind];
  const docWidth = Math.round(size * 0.5);
  const docHeight = Math.round(size * 0.62);
  const ear = Math.max(4, Math.round(docWidth * 0.28));
  const docColor =
    (kind === "log" || kind === "file") && resolvedScheme === "dark" ? "#71717A" : palette.doc;
  const earColor =
    (kind === "log" || kind === "file") && resolvedScheme === "dark" ? "#A1A1AA" : palette.ear;

  return (
    <CardIconTile size={size} tone={palette.tone}>
      <View
        style={{
          width: docWidth,
          height: docHeight,
          borderRadius: Math.max(3, Math.round(size * 0.09)),
          backgroundColor: docColor,
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
          paddingTop: Math.max(2, Math.round(ear * 0.45)),
        }}
      >
        <View
          style={{
            position: "absolute",
            top: 0,
            right: 0,
            width: ear,
            height: ear,
            backgroundColor: earColor,
            borderBottomLeftRadius: Math.max(2, Math.round(ear * 0.45)),
          }}
        />
        {kind === "html" ? (
          <GlobeIcon size={Math.max(10, Math.round(docWidth * 0.56))} color="#FFFFFF" />
        ) : kind === "image" ? (
          <GalleryIcon size={Math.max(10, Math.round(docWidth * 0.54))} color="#FFFFFF" />
        ) : kind === "audio" ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 1.5 }}>
            <View style={{ width: 2, height: Math.max(4, Math.round(docHeight * 0.24)), borderRadius: 1, backgroundColor: "#FFFFFF" }} />
            <View style={{ width: 2, height: Math.max(7, Math.round(docHeight * 0.42)), borderRadius: 1, backgroundColor: "#FFFFFF" }} />
            <View style={{ width: 2, height: Math.max(5, Math.round(docHeight * 0.3)), borderRadius: 1, backgroundColor: "#FFFFFF" }} />
          </View>
        ) : kind === "video" ? (
          <View
            style={{
              width: 0,
              height: 0,
              marginLeft: 2,
              borderTopWidth: Math.max(3.5, Math.round(docWidth * 0.2)),
              borderBottomWidth: Math.max(3.5, Math.round(docWidth * 0.2)),
              borderLeftWidth: Math.max(5.5, Math.round(docWidth * 0.32)),
              borderTopColor: "transparent",
              borderBottomColor: "transparent",
              borderLeftColor: "#FFFFFF",
            }}
          />
        ) : kind === "sheet" ? (
          <View style={{ width: docWidth * 0.56, gap: 2 }}>
            <View style={{ flexDirection: "row", gap: 2 }}>
              <View style={{ flex: 1, height: 2, borderRadius: 1, backgroundColor: "#FFFFFF" }} />
              <View style={{ flex: 1, height: 2, borderRadius: 1, backgroundColor: "#FFFFFF" }} />
            </View>
            <View style={{ flexDirection: "row", gap: 2 }}>
              <View style={{ flex: 1, height: 2, borderRadius: 1, backgroundColor: "#FFFFFF" }} />
              <View style={{ flex: 1, height: 2, borderRadius: 1, backgroundColor: "#FFFFFF" }} />
            </View>
          </View>
        ) : badge ? (
          <Text
            allowFontScaling={false}
            numberOfLines={1}
            style={text(badge.length >= 3 ? Math.max(6.5, Math.round(size * 0.175)) : Math.max(7.5, Math.round(size * 0.21)), {
              color: "#FFFFFF",
              weight: "800",
              letterSpacing: -0.3,
              includeFontPadding: false,
            })}
          >
            {badge}
          </Text>
        ) : null}
      </View>
    </CardIconTile>
  );
}

export function ToolKindIcon({
  toolName,
  size = 15,
  color,
}: {
  toolName?: string | undefined;
  size?: number;
  color?: string | undefined;
}) {
  switch (classifyToolKind(toolName)) {
    case "terminal":
      return <TerminalPromptIcon size={size} color={color} />;
    case "search":
      return <SearchIcon size={size} color={color} />;
    case "web":
      return <GlobeIcon size={size} color={color} />;
    case "agent":
      return <SparkIcon size={size} color={color} />;
    case "file":
      return <FileIcon size={size} color={color} />;
    default:
      return <GearIcon size={size} color={color} />;
  }
}
