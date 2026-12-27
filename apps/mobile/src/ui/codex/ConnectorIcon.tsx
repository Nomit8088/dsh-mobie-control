import { Image, View, type ImageSourcePropType } from "react-native";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { FileIcon } from "./icons.tsx";
import { useCodexColors } from "./tokens.ts";

import type { BotAppConnector } from "../../store/bot-store.ts";

export type ConnectorIconKind = BotAppConnector
  | "github"
  | "gmail"
  | "google-calendar"
  | "google-drive"
  | "google"
  | "feishu"
  | "wecom"
  | "qq-mail"
  | "notion"
  | "atlassian"
  | "linear"
  | "vercel"
  | "cloudflare"
  | "sentry"
  | "supabase"
  | "context7"
  | "deepwiki"
  | "mcp";

const CONNECTOR_IMAGES: Readonly<Record<Exclude<ConnectorIconKind, "obsidian">, ImageSourcePropType>> = {
  gitlab: require("../../../assets/connectors/gitlab.png"),
  cteam: require("../../../assets/connectors/cteam.png"),
  github: require("../../../assets/connectors/github.png"),
  gmail: require("../../../assets/connectors/gmail.png"),
  "google-calendar": require("../../../assets/connectors/google-calendar.png"),
  "google-drive": require("../../../assets/connectors/google-drive.png"),
  google: require("../../../assets/connectors/google.png"),
  feishu: require("../../../assets/connectors/feishu.png"),
  wecom: require("../../../assets/connectors/wecom.png"),
  "qq-mail": require("../../../assets/connectors/qq-mail.png"),
  notion: require("../../../assets/connectors/notion.png"),
  atlassian: require("../../../assets/connectors/atlassian.png"),
  linear: require("../../../assets/connectors/linear.png"),
  vercel: require("../../../assets/connectors/vercel.png"),
  cloudflare: require("../../../assets/connectors/cloudflare.png"),
  sentry: require("../../../assets/connectors/sentry.png"),
  supabase: require("../../../assets/connectors/supabase.png"),
  context7: require("../../../assets/connectors/context7.png"),
  deepwiki: require("../../../assets/connectors/deepwiki.png"),
  mcp: require("../../../assets/connectors/mcp.png"),
};

const FULL_BLEED = new Set<ConnectorIconKind>([
  "github",
  "cteam",
  "wecom",
  "qq-mail",
  "linear",
  "sentry",
  "context7",
  "deepwiki",
  "mcp",
]);

/** Dark-ink marks that need a bright tile even in dark mode to preserve contrast. */
const ALWAYS_LIGHT_TILE = new Set<ConnectorIconKind>(["notion", "vercel"]);

/**
 * Brand app icon tile for the Connector Hub and detail screens.
 * Uses crisp PNG brand marks framed in a squircle tile matching both light and dark themes.
 */
export function ConnectorIcon({ kind, size = 44, muted = false }: {
  kind: ConnectorIconKind;
  size?: number;
  muted?: boolean;
}) {
  const colors = useCodexColors();
  const dark = useTheme().resolvedScheme === "dark";
  const radius = Math.round(size * 0.27);
  // Obsidian keeps a vector placeholder until its official artwork lands with the deferred connector work.
  if (kind === "obsidian") {
    return (
      <View style={{ width: size, height: size, borderRadius: radius, alignItems: "center", justifyContent: "center",
        backgroundColor: "#6545B3", opacity: muted ? 0.48 : 1 }}>
        <FileIcon color="#FFFFFF" size={size * 0.54} />
      </View>
    );
  }
  const fullBleed = FULL_BLEED.has(kind);

  if (fullBleed) {
    return (
      <View
        style={{
          width: size,
          height: size,
          borderRadius: radius,
          overflow: "hidden",
          borderWidth: dark && (kind === "github" || kind === "linear" || kind === "sentry") ? 1 : 0,
          borderColor: colors.textTertiary,
          opacity: muted ? 0.48 : 1,
        }}
      >
        <Image
          source={CONNECTOR_IMAGES[kind]}
          style={{ width: "100%", height: "100%" }}
          resizeMode="cover"
        />
      </View>
    );
  }

  const inset = Math.max(5, Math.round(size * 0.14));
  const glyphSize = size - inset * 2;
  const tileBg = ALWAYS_LIGHT_TILE.has(kind) ? "#FFFFFF" : (dark ? colors.bgRow : "#FFFFFF");
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: tileBg,
        borderWidth: 1,
        borderColor: dark ? colors.border : colors.hairline,
        opacity: muted ? 0.48 : 1,
      }}
    >
      <Image
        source={CONNECTOR_IMAGES[kind]}
        style={{ width: glyphSize, height: glyphSize }}
        resizeMode="contain"
      />
    </View>
  );
}
