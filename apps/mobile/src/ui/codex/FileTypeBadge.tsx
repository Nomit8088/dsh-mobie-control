import type { ReactNode } from "react";
import { Text, View, type StyleProp, type ViewStyle } from "react-native";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { classifyAttachmentIcon, classifyToolKind, type FileIconKind } from "./file-icon-kind.ts";
import {
  ArchiveIcon,
  CodeBracketsIcon,
  FileIcon,
  FolderIcon,
  GalleryIcon,
  GearIcon,
  GlobeIcon,
  GridIcon,
  MonitorIcon,
  PlayIcon,
  SearchIcon,
  SparkIcon,
  TerminalPromptIcon,
  WaveIcon,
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

const FILE_ICONS: Record<FileIconKind, [CardIconTone, typeof FileIcon]> = {
  markdown: ["blue", FileIcon], html: ["blue", GlobeIcon], code: ["blue", CodeBracketsIcon],
  sheet: ["green", GridIcon], doc: ["purple", FileIcon], ppt: ["amber", MonitorIcon], pdf: ["red", FileIcon],
  image: ["cyan", GalleryIcon], audio: ["purple", WaveIcon], video: ["red", PlayIcon],
  archive: ["purple", ArchiveIcon], log: ["neutral", FileIcon], file: ["neutral", FileIcon],
};

export function FolderBadge() {
  const colors = useCodexColors();
  return <CardIconTile size={42} style={{ backgroundColor: colors.bgRow, borderWidth: 0 }}>
    <FolderIcon size={22} color={colors.textSecondary} />
  </CardIconTile>;
}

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
  const colors = useCodexColors();
  const classified = classifyAttachmentIcon({ name, ext, mimeType });
  const kind = explicitKind ?? classified.kind;
  const [tone, Icon] = FILE_ICONS[kind];
  const ink = tone === "purple" ? (resolvedScheme === "dark" ? "#C9ADFF" : "#6841C3")
    : tone === "amber" ? colors.warn : tone === "green" ? colors.online : tone === "red" ? colors.danger
    : tone === "neutral" ? colors.textSecondary : colors.mentionInk;
  const badge = kind === classified.kind && !["image", "audio", "video", "html", "code"].includes(kind) ? classified.badge : "";
  const showBadge = size >= 32 && badge && badge.length <= (size >= 36 ? 4 : 3);
  return <CardIconTile size={size} tone={tone} style={{ borderWidth: 0 }}>
    {showBadge
      ? <Text allowFontScaling={false} numberOfLines={1} style={text(badge.length === 4 ? 11 : 12, { color: ink, weight: "700", includeFontPadding: false })}>{badge}</Text>
      : <Icon size={size < 24 ? size - 2 : Math.round(size * 0.55)} color={ink} />}
  </CardIconTile>;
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
