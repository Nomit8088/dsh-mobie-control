/**
 * Line icons drawn with plain Views.
 *
 * The app intentionally ships no icon-font dependency (see the P2 dependency
 * notes); the reference ChatGPT mobile chrome uses thin monochrome line icons,
 * so these are drawn with bordered/rounded Views instead of emoji glyphs.
 *
 * Every icon resolves its own colour from the active palette unless the caller
 * passes one explicitly, so icons stay legible in both light and dark mode.
 */
import type { ReactNode } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";

import { useCodexColors } from "./tokens.ts";

export interface IconProps {
  size?: number;
  /** Defaults to the palette's secondary text colour. */
  color?: string;
  style?: StyleProp<ViewStyle>;
}

type IconRole = "text" | "secondary" | "tertiary" | "danger" | "invert";

function useIconColor(explicit: string | undefined, role: IconRole): string {
  const colors = useCodexColors();
  if (explicit !== undefined) return explicit;
  switch (role) {
    case "text":
      return colors.text;
    case "tertiary":
      return colors.textTertiary;
    case "danger":
      return colors.danger;
    case "invert":
      return colors.invert;
    default:
      return colors.textSecondary;
  }
}

/** ☰ three stacked bars. */
export function MenuIcon({ size = 18, color, style }: IconProps) {
  const ink = useIconColor(color, "text");
  const barHeight = Math.max(1.6, size * 0.1);
  return (
    <View style={[{ width: size, gap: Math.max(3, size * 0.19) }, style]}>
      {[0, 1, 2].map((index) => (
        <View key={index} style={{ width: size, height: barHeight, borderRadius: barHeight, backgroundColor: ink }} />
      ))}
    </View>
  );
}

/** Window with a leading sidebar. */
export function SidebarIcon({ size = 18, color, style }: IconProps) {
  const ink = useIconColor(color, "text");
  return <View style={[{ width: size, height: size * 0.8, borderWidth: 1.6, borderColor: ink, borderRadius: 3 }, style]}>
    <View style={{ position: "absolute", left: size * 0.27, top: 0, bottom: 0, width: 1.6, backgroundColor: ink }} />
  </View>;
}

/** Magnifier: ring + rotated handle. */
export function SearchIcon({ size = 18, color, style }: IconProps) {
  const ink = useIconColor(color, "text");
  const ring = size * 0.78;
  const stroke = Math.max(1.6, size * 0.1);
  return (
    <View style={[{ width: size, height: size }, style]}>
      <View
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          width: ring,
          height: ring,
          borderRadius: ring / 2,
          borderWidth: stroke,
          borderColor: ink,
        }}
      />
      <View
        style={{
          position: "absolute",
          right: 0,
          bottom: stroke * 0.4,
          width: size * 0.42,
          height: stroke,
          borderRadius: stroke,
          backgroundColor: ink,
          transform: [{ rotate: "45deg" }],
        }}
      />
    </View>
  );
}

/** A slash, used for host commands and skills. */
export function SlashIcon({ size = 18, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.8, size * 0.12);
  return (
    <View style={[{ width: size, height: size, alignItems: "center", justifyContent: "center" }, style]}>
      <View
        style={{
          width: stroke,
          height: size * 0.86,
          borderRadius: stroke,
          backgroundColor: ink,
          transform: [{ rotate: "28deg" }],
        }}
      />
    </View>
  );
}

/** ＋ two crossing bars. */
export function PlusIcon({ size = 18, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.8, size * 0.11);
  return (
    <View style={[{ width: size, height: size, alignItems: "center", justifyContent: "center" }, style]}>
      <View style={{ position: "absolute", width: size, height: stroke, borderRadius: stroke, backgroundColor: ink }} />
      <View style={{ position: "absolute", width: stroke, height: size, borderRadius: stroke, backgroundColor: ink }} />
    </View>
  );
}

export function ConnectorsIcon({ size = 18, color, style }: IconProps) {
  const ink = useIconColor(color, "text");
  const tile = size * 0.4;
  const gap = size - tile;
  return (
    <View style={[{ width: size, height: size }, style]}>
      {[{ top: 0, left: 0 }, { top: 0, left: gap }, { top: gap, left: 0 }].map(({ top, left }) => (
        <View key={`${top}:${left}`} style={{ position: "absolute", top, left, width: tile, height: tile,
          borderWidth: 1.5, borderRadius: 2, borderColor: ink }} />
      ))}
      <View style={{ position: "absolute", right: 0, bottom: 0 }}><PlusIcon size={tile} color={ink} /></View>
    </View>
  );
}

/** ⌄ chevron pointing down. */
export function ChevronDownIcon({ size = 12, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.6, size * 0.14);
  const arm = size * 0.72;
  return (
    <View style={[{ width: size, height: size * 0.6, justifyContent: "center" }, style]}>
      <View
        style={{
          width: arm,
          height: stroke,
          borderRadius: stroke,
          backgroundColor: ink,
          transform: [{ rotate: "45deg" }],
          marginLeft: -arm * 0.12,
        }}
      />
      <View
        style={{
          position: "absolute",
          right: 0,
          width: arm,
          height: stroke,
          borderRadius: stroke,
          backgroundColor: ink,
          transform: [{ rotate: "-45deg" }],
          marginRight: -arm * 0.12,
        }}
      />
    </View>
  );
}

/** ✕ close. */
export function CloseIcon({ size = 14, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.6, size * 0.12);
  return (
    <View style={[{ width: size, height: size, alignItems: "center", justifyContent: "center" }, style]}>
      <View
        style={{ position: "absolute", width: size, height: stroke, borderRadius: stroke, backgroundColor: ink, transform: [{ rotate: "45deg" }] }}
      />
      <View
        style={{ position: "absolute", width: size, height: stroke, borderRadius: stroke, backgroundColor: ink, transform: [{ rotate: "-45deg" }] }}
      />
    </View>
  );
}

/** Circled ✕: the composer's expanded attachment toggle. */
export function CircleCloseIcon({ size = 18, color, style }: IconProps) {
  const ink = useIconColor(color, "text");
  const stroke = Math.max(1.4, size * 0.08);
  const bar = Math.max(1.6, size * 0.1);
  const arm = size * 0.4;
  return (
    <View
      style={[
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          borderWidth: stroke,
          borderColor: ink,
          alignItems: "center",
          justifyContent: "center",
        },
        style,
      ]}
    >
      <View style={{ position: "absolute", width: arm, height: bar, borderRadius: bar, backgroundColor: ink, transform: [{ rotate: "45deg" }] }} />
      <View style={{ position: "absolute", width: arm, height: bar, borderRadius: bar, backgroundColor: ink, transform: [{ rotate: "-45deg" }] }} />
    </View>
  );
}

/** ↑ send arrow. */
export function ArrowUpIcon({ size = 18, color, style }: IconProps) {
  const ink = useIconColor(color, "invert");
  const stroke = Math.max(1.9, size * 0.11);
  const arm = size * 0.44;
  return (
    <View style={[{ width: size, height: size, alignItems: "center", justifyContent: "center" }, style]}>
      <View style={{ position: "absolute", width: stroke, height: size * 0.82, borderRadius: stroke, backgroundColor: ink }} />
      <View
        style={{
          position: "absolute",
          top: size * 0.1,
          left: size * 0.12,
          width: arm,
          height: stroke,
          borderRadius: stroke,
          backgroundColor: ink,
          transform: [{ rotate: "-45deg" }],
        }}
      />
      <View
        style={{
          position: "absolute",
          top: size * 0.1,
          right: size * 0.12,
          width: arm,
          height: stroke,
          borderRadius: stroke,
          backgroundColor: ink,
          transform: [{ rotate: "45deg" }],
        }}
      />
    </View>
  );
}

/** Three slider tracks: quick controls and send options. */
export function SlidersIcon({ size = 18, color, style }: IconProps) {
  const ink = useIconColor(color, "text");
  return <View style={[{ width: size, height: size, justifyContent: "space-around" }, style]}>
    {[0.28, 0.7, 0.4].map((position, index) => <View key={index} style={{ height: 2, backgroundColor: ink, borderRadius: 1 }}>
      <View style={{ position: "absolute", left: size * position, top: -2, width: 4, height: 6, borderRadius: 2, backgroundColor: ink }} />
    </View>)}
  </View>;
}

/** Microphone: capsule + stand. */
export function MicIcon({ size = 18, color, style }: IconProps) {
  const ink = useIconColor(color, "text");
  const stroke = Math.max(1.5, size * 0.09);
  const bodyWidth = size * 0.42;
  const bodyHeight = size * 0.62;
  return (
    <View style={[{ width: size, height: size, alignItems: "center" }, style]}>
      <View
        style={{
          width: bodyWidth,
          height: bodyHeight,
          borderRadius: bodyWidth / 2,
          borderWidth: stroke,
          borderColor: ink,
          marginTop: size * 0.06,
        }}
      />
      <View
        style={{
          position: "absolute",
          bottom: size * 0.24,
          width: size * 0.62,
          height: size * 0.34,
          borderBottomLeftRadius: size * 0.31,
          borderBottomRightRadius: size * 0.31,
          borderWidth: stroke,
          borderTopWidth: 0,
          borderColor: ink,
        }}
      />
      <View style={{ position: "absolute", bottom: 0, width: stroke, height: size * 0.2, borderRadius: stroke, backgroundColor: ink }} />
    </View>
  );
}

/** Laptop outline used inside the device chips. */
export function LaptopIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.3, size * 0.085);
  const screenWidth = size * 0.86;
  const screenHeight = size * 0.56;
  return (
    <View style={[{ width: size, height: size * 0.82, alignItems: "center", justifyContent: "center" }, style]}>
      <View
        style={{
          width: screenWidth,
          height: screenHeight,
          borderWidth: stroke,
          borderColor: ink,
          borderRadius: size * 0.12,
        }}
      />
      <View style={{ marginTop: size * 0.06, width: size, height: stroke, borderRadius: stroke, backgroundColor: ink }} />
    </View>
  );
}

/** Small solid dot used for connection state. */
export function DotIcon({ size = 6, color, style }: IconProps) {
  const ink = useIconColor(color, "tertiary");
  return <View style={[{ width: size, height: size, borderRadius: size / 2, backgroundColor: ink }, style]} />;
}

/** Rounded-rect "envelope": approvals inbox. */
export function MailIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.4, size * 0.09);
  return (
    <View style={[{ width: size, height: size * 0.74, borderWidth: stroke, borderColor: ink, borderRadius: size * 0.16 }, style]}>
      <View
        style={{
          position: "absolute",
          left: size * 0.1,
          top: size * 0.16,
          width: size * 0.62,
          height: stroke,
          backgroundColor: ink,
          borderRadius: stroke,
          transform: [{ rotate: "22deg" }],
        }}
      />
      <View
        style={{
          position: "absolute",
          right: size * 0.1,
          top: size * 0.16,
          width: size * 0.62,
          height: stroke,
          backgroundColor: ink,
          borderRadius: stroke,
          transform: [{ rotate: "-22deg" }],
        }}
      />
    </View>
  );
}

/** Gear: a ring plus eight teeth drawn outside the ring. */
export function GearIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.3, size * 0.1);
  const ring = size * 0.56;
  const tooth = size * 0.16;
  return (
    <View style={[{ width: size, height: size, alignItems: "center", justifyContent: "center" }, style]}>
      {[0, 45, 90, 135, 180, 225, 270, 315].map((angle) => (
        <View
          key={angle}
          style={{
            position: "absolute",
            width: stroke,
            height: size,
            alignItems: "center",
            transform: [{ rotate: `${String(angle)}deg` }],
          }}
        >
          <View style={{ width: tooth, height: tooth, borderRadius: tooth * 0.3, backgroundColor: ink }} />
        </View>
      ))}
      <View style={{ width: ring, height: ring, borderRadius: ring / 2, borderWidth: stroke, borderColor: ink }} />
    </View>
  );
}

/** Refresh: ring plus an arrow head at the top-right. */
export function RefreshIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.4, size * 0.1);
  const ring = size * 0.74;
  const head = size * 0.24;
  return (
    <View style={[{ width: size, height: size, alignItems: "center", justifyContent: "center" }, style]}>
      <View style={{ width: ring, height: ring, borderRadius: ring / 2, borderWidth: stroke, borderColor: ink }} />
      <View
        style={{
          position: "absolute",
          top: 0,
          right: size * 0.02,
          width: 0,
          height: 0,
          borderTopWidth: head,
          borderBottomWidth: head,
          borderLeftWidth: head * 1.4,
          borderTopColor: "transparent",
          borderBottomColor: "transparent",
          borderLeftColor: ink,
          transform: [{ rotate: "-18deg" }],
        }}
      />
    </View>
  );
}

/** Square: stop. */
export function StopIcon({ size = 14, color, style }: IconProps) {
  const ink = useIconColor(color, "danger");
  return <View style={[{ width: size, height: size, borderRadius: size * 0.18, backgroundColor: ink }, style]} />;
}

/** Filled circle with a bar: info. */
export function InfoIcon({ size = 15, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.3, size * 0.09);
  return (
    <View
      style={[
        { width: size, height: size, borderRadius: size / 2, borderWidth: stroke, borderColor: ink, alignItems: "center", justifyContent: "center" },
        style,
      ]}
    >
      <View style={{ width: stroke, height: size * 0.34, backgroundColor: ink, borderRadius: stroke }} />
      <View style={{ width: stroke, height: stroke, backgroundColor: ink, borderRadius: stroke, marginBottom: size * 0.1 }} />
    </View>
  );
}

/** Power: ring plus a stem above it. */
export function PowerIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "danger");
  const stroke = Math.max(1.4, size * 0.1);
  const ring = size * 0.74;
  return (
    <View style={[{ width: size, height: size, alignItems: "center", justifyContent: "flex-end" }, style]}>
      <View style={{ width: ring, height: ring, borderRadius: ring / 2, borderWidth: stroke, borderColor: ink, marginBottom: size * 0.02 }} />
      <View style={{ position: "absolute", top: 0, width: stroke, height: size * 0.44, backgroundColor: ink, borderRadius: stroke }} />
    </View>
  );
}

/** Camera: body + lens. */
export function CameraIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.4, size * 0.09);
  const lens = size * 0.42;
  return (
    <View
      style={[
        { width: size, height: size * 0.8, borderWidth: stroke, borderColor: ink, borderRadius: size * 0.18, alignItems: "center", justifyContent: "center" },
        style,
      ]}
    >
      <View style={{ width: lens, height: lens, borderRadius: lens / 2, borderWidth: stroke, borderColor: ink }} />
    </View>
  );
}

/** Gallery: rounded picture frame holding a sun and a mountain. */
export function GalleryIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.3, size * 0.085);
  const sun = Math.max(2, size * 0.15);
  return (
    <View
      style={[
        {
          width: size,
          height: size * 0.86,
          borderWidth: stroke,
          borderColor: ink,
          borderRadius: size * 0.18,
          overflow: "hidden",
        },
        style,
      ]}
    >
      <View
        style={{
          position: "absolute",
          top: size * 0.12,
          right: size * 0.14,
          width: sun,
          height: sun,
          borderRadius: sun / 2,
          backgroundColor: ink,
        }}
      />
      <View
        style={{
          position: "absolute",
          bottom: 0,
          left: size * 0.06,
          width: 0,
          height: 0,
          borderLeftWidth: size * 0.3,
          borderRightWidth: size * 0.3,
          borderBottomWidth: size * 0.4,
          borderLeftColor: "transparent",
          borderRightColor: "transparent",
          borderBottomColor: ink,
        }}
      />
      <View
        style={{
          position: "absolute",
          bottom: 0,
          right: 0,
          width: 0,
          height: 0,
          borderLeftWidth: size * 0.2,
          borderRightWidth: size * 0.2,
          borderBottomWidth: size * 0.27,
          borderLeftColor: "transparent",
          borderRightColor: "transparent",
          borderBottomColor: ink,
          opacity: 0.7,
        }}
      />
    </View>
  );
}

/** File: page outline with text lines. */
export function FileIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.3, size * 0.085);
  const pageWidth = size * 0.74;
  const pageHeight = size;
  return (
    <View style={[{ width: size, height: size, alignItems: "center", justifyContent: "center" }, style]}>
      <View
        style={{
          width: pageWidth,
          height: pageHeight,
          borderWidth: stroke,
          borderColor: ink,
          borderRadius: size * 0.14,
          paddingHorizontal: pageWidth * 0.18,
          paddingVertical: pageHeight * 0.2,
          justifyContent: "center",
          gap: Math.max(2, pageHeight * 0.1),
        }}
      >
        <View style={{ width: "100%", height: stroke, borderRadius: stroke, backgroundColor: ink }} />
        <View style={{ width: "100%", height: stroke, borderRadius: stroke, backgroundColor: ink }} />
        <View style={{ width: "62%", height: stroke, borderRadius: stroke, backgroundColor: ink }} />
      </View>
    </View>
  );
}

/** Keyboard: rounded body with key dots. */
export function KeyboardIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.4, size * 0.09);
  return (
    <View
      style={[
        {
          width: size,
          height: size * 0.7,
          borderWidth: stroke,
          borderColor: ink,
          borderRadius: size * 0.16,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: size * 0.09,
        },
        style,
      ]}
    >
      {[0, 1, 2].map((key) => (
        <View key={key} style={{ width: stroke * 1.4, height: stroke * 1.4, borderRadius: stroke, backgroundColor: ink }} />
      ))}
    </View>
  );
}

function SideChevron({ size, color, style, direction }: IconProps & { size: number; color: string; direction: "left" | "right" }) {
  const stroke = Math.max(1.6, size * 0.14);
  const arm = size * 0.55;
  const offset = arm * Math.SQRT1_2 / 2 - stroke * 0.25;
  const angle = direction === "right" ? 45 : -45;
  return <View style={[{ width: size * 0.64, height: size, alignItems: "center", justifyContent: "center" }, style]}>
    <View style={{ position: "absolute", width: arm, height: stroke, borderRadius: stroke, backgroundColor: color,
      transform: [{ translateY: -offset }, { rotate: `${angle}deg` }] }} />
    <View style={{ position: "absolute", width: arm, height: stroke, borderRadius: stroke, backgroundColor: color,
      transform: [{ translateY: offset }, { rotate: `${-angle}deg` }] }} />
  </View>;
}

/** Chevron pointing right (list disclosure). */
export function ChevronRightIcon({ size = 12, color, style }: IconProps) {
  return <SideChevron size={size} color={useIconColor(color, "tertiary")} style={style} direction="right" />;
}

/** Chevron pointing left (back). */
export function ChevronLeftIcon({ size = 14, color, style }: IconProps) {
  return <SideChevron size={size} color={useIconColor(color, "text")} style={style} direction="left" />;
}

/** Six-dot grip: the session card's drag handle. */
export function GripIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "tertiary");
  const dot = Math.max(2, size * 0.16);
  return (
    <View style={[{ width: size * 0.72, height: size, flexDirection: "row", alignItems: "center", justifyContent: "space-between" }, style]}>
      {[0, 1].map((column) => (
        <View key={column} style={{ height: size, justifyContent: "space-between" }}>
          {[0, 1, 2].map((row) => (
            <View key={row} style={{ width: dot, height: dot, borderRadius: dot / 2, backgroundColor: ink }} />
          ))}
        </View>
      ))}
    </View>
  );
}

/** Archive box: lid, body and a slot. Used by the 「筛选会话」 control. */
export function ArchiveIcon({ size = 18, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.5, size * 0.095);
  const lidHeight = size * 0.2;
  const bodyWidth = size * 0.78;
  const bodyHeight = size * 0.62;
  return (
    <View style={[{ width: size, height: size, alignItems: "center", justifyContent: "center" }, style]}>
      <View style={{ width: size, height: lidHeight, borderWidth: stroke, borderColor: ink, borderRadius: size * 0.1 }} />
      <View
        style={{
          width: bodyWidth,
          height: bodyHeight,
          borderWidth: stroke,
          borderTopWidth: 0,
          borderColor: ink,
          borderBottomLeftRadius: size * 0.12,
          borderBottomRightRadius: size * 0.12,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <View style={{ width: size * 0.34, height: stroke, borderRadius: stroke, backgroundColor: ink }} />
      </View>
    </View>
  );
}

/** Folder: a tab over a rounded body. Used by Bot folder rows. */
export function FolderIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.4, size * 0.09);
  return (
    <View style={[{ width: size, height: size, alignItems: "center", justifyContent: "center" }, style]}>
      <View style={{
        position: "absolute", top: size * 0.14, left: size * 0.08, width: size * 0.42, height: size * 0.16,
        borderWidth: stroke, borderBottomWidth: 0, borderColor: ink,
        borderTopLeftRadius: size * 0.08, borderTopRightRadius: size * 0.06,
      }} />
      <View style={{
        position: "absolute", top: size * 0.28, width: size * 0.8, height: size * 0.5,
        borderWidth: stroke, borderColor: ink, borderRadius: size * 0.1,
      }} />
    </View>
  );
}

/** Folder with a plus, for creating a Bot folder. */
export function FolderPlusIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.4, size * 0.09);
  return (
    <View style={[{ width: size, height: size, alignItems: "center", justifyContent: "center" }, style]}>
      <FolderIcon size={size * 0.86} color={ink} style={{ position: "absolute", left: 0, top: size * 0.04 }} />
      <View style={{ position: "absolute", right: 0, bottom: size * 0.02, width: size * 0.34, height: stroke, borderRadius: stroke, backgroundColor: ink }} />
      <View style={{ position: "absolute", right: size * 0.12, bottom: 0, width: stroke, height: size * 0.34, borderRadius: stroke, backgroundColor: ink }} />
    </View>
  );
}

/** Check mark for the Bot's current folder. */
export function CheckIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "text");
  const stroke = Math.max(1.6, size * 0.12);
  return (
    <View style={[{ width: size, height: size, alignItems: "center", justifyContent: "center" }, style]}>
      <View style={{
        position: "absolute", width: size * 0.28, height: stroke, borderRadius: stroke, backgroundColor: ink,
        transform: [{ translateX: -size * 0.12 }, { translateY: size * 0.06 }, { rotate: "45deg" }],
      }} />
      <View style={{
        position: "absolute", width: size * 0.52, height: stroke, borderRadius: stroke, backgroundColor: ink,
        transform: [{ translateX: size * 0.08 }, { translateY: -size * 0.02 }, { rotate: "-45deg" }],
      }} />
    </View>
  );
}

export function ChecklistIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  return <View style={[{ width: size, height: size, justifyContent: "space-around" }, style]}>
    {[0, 1].map(i => <View key={i} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
      <CheckIcon size={size / 2} color={ink} />
      <View style={{ width: size * 0.44, height: size * 0.09, borderRadius: 1, backgroundColor: ink }} />
    </View>)}
  </View>;
}

export function SaveIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const line = { borderColor: ink, borderWidth: size * 0.09 };
  return <View style={[{ width: size, height: size, ...line, borderRadius: size * 0.16,
    alignItems: "center", justifyContent: "space-between" }, style]}>
    <View style={{ ...line, width: "52%", height: "35%", borderTopWidth: 0 }} />
    <View style={{ ...line, width: "70%", height: "45%", borderBottomWidth: 0 }} />
  </View>;
}

/** Pin: a slanted needle over a rounded head. */
export function PinIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.4, size * 0.1);
  return (
    <View style={[{ width: size, height: size, alignItems: "center", justifyContent: "center" }, style]}>
      <View
        style={{
          width: size * 0.44,
          height: size * 0.44,
          borderWidth: stroke,
          borderColor: ink,
          borderRadius: size * 0.14,
          transform: [{ rotate: "45deg" }],
          marginBottom: size * 0.1,
        }}
      />
      <View style={{ position: "absolute", bottom: 0, width: stroke, height: size * 0.42, borderRadius: stroke, backgroundColor: ink }} />
    </View>
  );
}

/** Branch outline, matching the DSH session menu's fork metaphor. */
export function ForkIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.4, size * 0.09);
  const node = size * 0.27;
  const track = { position: "absolute" as const, left: node / 2 - stroke / 2, backgroundColor: ink, width: stroke };
  const circle = { position: "absolute" as const, width: node, height: node, borderRadius: node / 2, borderWidth: stroke, borderColor: ink };
  return <View style={[{ width: size, height: size }, style]}>
    <View style={[track, { top: node, bottom: node }]} />
    <View style={{ position: "absolute", left: node / 2, right: node / 2 - stroke / 2,
      top: node + size * 0.1, height: size * 0.44, borderRightWidth: stroke, borderBottomWidth: stroke,
      borderColor: ink, borderBottomRightRadius: size * 0.5 }} />
    <View style={[circle, { top: 0, left: 0 }]} />
    <View style={[circle, { bottom: 0, left: 0 }]} />
    <View style={[circle, { top: size * 0.1, right: 0 }]} />
  </View>;
}

/** Two overlapping outlines for copying an identifier. */
export function CopyIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.4, size * 0.09);
  const square = size * 0.68;
  const frame = { position: "absolute" as const, width: square, height: square, borderRadius: size * 0.14, borderColor: ink };
  return <View style={[{ width: size, height: size }, style]}>
    <View style={[frame, { top: 0, left: 0, borderTopWidth: stroke, borderLeftWidth: stroke }]} />
    <View style={[frame, { right: 0, bottom: 0, borderWidth: stroke }]} />
  </View>;
}

/*
 * Permission-preset icons below. Appended last on purpose: other features import
 * the icons above by name, so the existing exports keep their positions.
 */

/**
 * Shield outline shared by the permission-preset icons.
 *
 * A true shield needs an SVG path, and this app ships no icon dependency; a
 * rounded crest with a strongly rounded bottom reads as a shield at these sizes
 * and keeps the same thin monochrome stroke as the rest of the file.
 */
function ShieldFrame({ size, color, style, children }: {
  /** Resolved pixel size; callers pass their own default. */
  size: number;
  color?: string;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.3, size * 0.085);
  return (
    <View style={[{ width: size, height: size, alignItems: "center", justifyContent: "center" }, style]}>
      <View
        style={{
          position: "absolute",
          width: size * 0.9,
          height: size * 0.96,
          borderWidth: stroke,
          borderColor: ink,
          borderTopLeftRadius: size * 0.22,
          borderTopRightRadius: size * 0.22,
          borderBottomLeftRadius: size * 0.46,
          borderBottomRightRadius: size * 0.46,
        }}
      />
      {children}
    </View>
  );
}

/** Shield with a check: read-only sandbox, nothing on disk may change. */
export function PermissionReadOnlyIcon({ size = 20, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.4, size * 0.1);
  return (
    <ShieldFrame size={size} color={color} style={style}>
      <View style={{ width: size * 0.52, height: size * 0.4 }}>
        <View
          style={{
            position: "absolute",
            left: 0,
            top: "34%",
            width: "42%",
            height: stroke,
            borderRadius: stroke,
            backgroundColor: ink,
            transform: [{ rotate: "45deg" }],
          }}
        />
        <View
          style={{
            position: "absolute",
            left: "24%",
            top: "22%",
            width: "76%",
            height: stroke,
            borderRadius: stroke,
            backgroundColor: ink,
            transform: [{ rotate: "-45deg" }],
          }}
        />
      </View>
    </ShieldFrame>
  );
}

/** Shield with a pencil stroke: edits allowed, but only inside the workspace. */
export function PermissionWorkspaceWriteIcon({ size = 20, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.4, size * 0.1);
  const nib = Math.max(2, size * 0.15);
  return (
    <ShieldFrame size={size} color={color} style={style}>
      <View style={{ width: size * 0.56, height: size * 0.56 }}>
        <View
          style={{
            position: "absolute",
            left: "12%",
            top: "44%",
            width: "74%",
            height: stroke,
            borderRadius: stroke,
            backgroundColor: ink,
            transform: [{ rotate: "-45deg" }],
          }}
        />
        <View
          style={{
            position: "absolute",
            left: 0,
            bottom: 0,
            width: nib,
            height: nib,
            borderBottomLeftRadius: nib * 0.6,
            backgroundColor: ink,
          }}
        />
      </View>
    </ShieldFrame>
  );
}

/** Shield with an exclamation: the unrestricted preset, the one with real risk. */
export function PermissionFullAccessIcon({ size = 20, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.4, size * 0.1);
  return (
    <ShieldFrame size={size} color={color} style={style}>
      <View style={{ alignItems: "center", gap: Math.max(1.6, size * 0.08) }}>
        <View style={{ width: stroke, height: size * 0.26, borderRadius: stroke, backgroundColor: ink }} />
        <View style={{ width: stroke, height: stroke, borderRadius: stroke, backgroundColor: ink }} />
      </View>
    </ShieldFrame>
  );
}

/** Six-spoke spark: the experimental same-model auto-review preset (EXP). */
export function PermissionAutoReviewIcon({ size = 20, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.4, size * 0.09);
  const arm = size * 0.66;
  return (
    <View style={[{ width: size, height: size, alignItems: "center", justifyContent: "center" }, style]}>
      {[0, 60, 120].map((angle) => (
        <View
          key={angle}
          style={{
            position: "absolute",
            width: arm,
            height: stroke,
            borderRadius: stroke,
            backgroundColor: ink,
            transform: [{ rotate: `${String(angle)}deg` }],
          }}
        />
      ))}
    </View>
  );
}

/** Four-point geometric spark for the on-device assistant. */
export function SparkIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.4, size * 0.095);
  const arm = size * 0.86;
  const diag = size * 0.46;
  return (
    <View style={[{ width: size, height: size, alignItems: "center", justifyContent: "center" }, style]}>
      <View style={{ position: "absolute", width: stroke, height: arm, borderRadius: stroke, backgroundColor: ink }} />
      <View style={{ position: "absolute", width: arm, height: stroke, borderRadius: stroke, backgroundColor: ink }} />
      <View style={{ position: "absolute", width: diag, height: diag, borderWidth: stroke, borderColor: ink, borderRadius: stroke * 0.6, transform: [{ rotate: "45deg" }] }} />
    </View>
  );
}

/** Speech bubble outline for session rows. */
export function ChatBubbleIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.35, size * 0.09);
  const tail = Math.max(3, size * 0.24);
  return (
    <View style={[{ width: size, height: size, alignItems: "center", justifyContent: "center" }, style]}>
      <View
        style={{
          width: size * 0.92,
          height: size * 0.74,
          borderRadius: size * 0.24,
          borderBottomLeftRadius: size * 0.08,
          borderWidth: stroke,
          borderColor: ink,
          marginBottom: size * 0.08,
          paddingHorizontal: size * 0.18,
          justifyContent: "center",
          gap: Math.max(2, size * 0.11),
        }}
      >
        <View style={{ width: "86%", height: stroke, borderRadius: stroke, backgroundColor: ink }} />
        <View style={{ width: "58%", height: stroke, borderRadius: stroke, backgroundColor: ink }} />
      </View>
      <View
        style={{
          position: "absolute",
          left: size * 0.12,
          bottom: size * 0.04,
          width: tail,
          height: tail,
          borderLeftWidth: stroke,
          borderBottomWidth: stroke,
          borderColor: ink,
          transform: [{ skewY: "-28deg" }],
        }}
      />
    </View>
  );
}

/** Geometric lightbulb icon for deep thinking cards. */
export function ThinkIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.35, size * 0.09);
  const bulb = size * 0.62;
  return (
    <View style={[{ width: size, height: size, alignItems: "center", justifyContent: "center" }, style]}>
      <View
        style={{
          width: bulb,
          height: bulb,
          borderRadius: bulb / 2,
          borderWidth: stroke,
          borderColor: ink,
          marginBottom: size * 0.18,
        }}
      />
      <View
        style={{
          position: "absolute",
          bottom: size * 0.15,
          width: size * 0.34,
          height: stroke,
          borderRadius: stroke,
          backgroundColor: ink,
        }}
      />
      <View
        style={{
          position: "absolute",
          bottom: size * 0.02,
          width: size * 0.24,
          height: stroke,
          borderRadius: stroke,
          backgroundColor: ink,
        }}
      />
    </View>
  );
}

/** Compact `< / >` outline for code tools and edit summaries. */
export function CodeBracketsIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.4, size * 0.095);
  const arm = size * 0.32;
  return (
    <View style={[{ width: size, height: size, alignItems: "center", justifyContent: "center" }, style]}>
      <View
        style={{
          position: "absolute",
          left: size * 0.08,
          width: arm,
          height: arm,
          borderLeftWidth: stroke,
          borderBottomWidth: stroke,
          borderColor: ink,
          transform: [{ rotate: "45deg" }],
        }}
      />
      <View
        style={{
          width: stroke,
          height: size * 0.68,
          borderRadius: stroke,
          backgroundColor: ink,
          transform: [{ rotate: "18deg" }],
        }}
      />
      <View
        style={{
          position: "absolute",
          right: size * 0.08,
          width: arm,
          height: arm,
          borderTopWidth: stroke,
          borderRightWidth: stroke,
          borderColor: ink,
          transform: [{ rotate: "45deg" }],
        }}
      />
    </View>
  );
}

/** Terminal frame with `>_` prompt for shell tools. */
export function TerminalPromptIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.35, size * 0.09);
  return (
    <View
      style={[
        {
          width: size,
          height: size * 0.84,
          borderWidth: stroke,
          borderColor: ink,
          borderRadius: size * 0.18,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: size * 0.14,
        },
        style,
      ]}
    >
      <View
        style={{
          width: size * 0.24,
          height: size * 0.24,
          borderTopWidth: stroke,
          borderRightWidth: stroke,
          borderColor: ink,
          transform: [{ rotate: "45deg" }],
        }}
      />
      <View style={{ width: size * 0.22, height: stroke, borderRadius: stroke, backgroundColor: ink, marginTop: size * 0.14 }} />
    </View>
  );
}

/** Globe outline for web tools and HTML cards. */
export function GlobeIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.25, size * 0.085);
  return (
    <View
      style={[
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          borderWidth: stroke,
          borderColor: ink,
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
        },
        style,
      ]}
    >
      <View style={{ position: "absolute", width: size * 0.48, height: size, borderRadius: size * 0.24, borderWidth: stroke, borderColor: ink }} />
      <View style={{ position: "absolute", width: size, height: stroke, backgroundColor: ink }} />
    </View>
  );
}

/** Exclamation circle for pending approval cards. */
export function AlertCircleIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.35, size * 0.09);
  return (
    <View
      style={[
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          borderWidth: stroke,
          borderColor: ink,
          alignItems: "center",
          justifyContent: "center",
          gap: Math.max(1.4, size * 0.08),
        },
        style,
      ]}
    >
      <View style={{ width: stroke, height: size * 0.34, borderRadius: stroke, backgroundColor: ink }} />
      <View style={{ width: stroke, height: stroke, borderRadius: stroke, backgroundColor: ink }} />
    </View>
  );
}

/** Question-mark circle for pending question cards. */
export function QuestionCircleIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.35, size * 0.09);
  const hook = size * 0.34;
  return (
    <View
      style={[
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          borderWidth: stroke,
          borderColor: ink,
          alignItems: "center",
          justifyContent: "center",
        },
        style,
      ]}
    >
      <View
        style={{
          width: hook,
          height: hook,
          borderRadius: hook / 2,
          borderWidth: stroke,
          borderBottomColor: "transparent",
          borderLeftColor: "transparent",
          borderTopColor: ink,
          borderRightColor: ink,
          transform: [{ rotate: "-15deg" }],
          marginBottom: size * 0.08,
        }}
      />
      <View style={{ position: "absolute", bottom: size * 0.16, width: stroke, height: stroke, borderRadius: stroke, backgroundColor: ink }} />
    </View>
  );
}

/** Compact clock outline for timestamps and schedules. */
export function ClockIcon({ size = 14, color, style }: IconProps) {
  const ink = useIconColor(color, "tertiary");
  const stroke = Math.max(1.25, size * 0.095);
  return (
    <View
      style={[
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          borderWidth: stroke,
          borderColor: ink,
          alignItems: "center",
          justifyContent: "center",
        },
        style,
      ]}
    >
      <View
        style={{
          position: "absolute",
          top: size * 0.22,
          left: size * 0.46,
          width: size * 0.24,
          height: size * 0.3,
          borderLeftWidth: stroke,
          borderBottomWidth: stroke,
          borderColor: ink,
        }}
      />
    </View>
  );
}

/** Open inbox tray outline, used for Global Inbox in the top navigation bar. */
export function InboxIcon({ size = 18, color, style }: IconProps) {
  const ink = useIconColor(color, "text");
  const stroke = Math.max(1.6, size * 0.095);
  return (
    <View style={[{ width: size, height: size, alignItems: "center", justifyContent: "center" }, style]}>
      <View
        style={{
          width: size * 0.88,
          height: size * 0.78,
          borderRadius: Math.max(3, size * 0.2),
          borderWidth: stroke,
          borderColor: ink,
          overflow: "hidden",
          justifyContent: "flex-end",
        }}
      >
        <View
          style={{
            height: size * 0.34,
            borderTopWidth: stroke,
            borderTopColor: ink,
            alignItems: "center",
          }}
        >
          <View
            style={{
              width: size * 0.34,
              height: size * 0.16,
              marginTop: -stroke,
              borderLeftWidth: stroke,
              borderRightWidth: stroke,
              borderBottomWidth: stroke,
              borderBottomLeftRadius: size * 0.12,
              borderBottomRightRadius: size * 0.12,
              borderColor: ink,
            }}
          />
        </View>
      </View>
    </View>
  );
}

/** Compact up-down chevron pair (↕), used as the dual-mode whale switcher cue. */
export function SwapVerticalIcon({ size = 12, color, style }: IconProps) {
  const ink = useIconColor(color, "tertiary");
  const stroke = Math.max(1.4, size * 0.13);
  const wing = size * 0.42;
  return (
    <View style={[{ width: size, height: size, alignItems: "center", justifyContent: "space-between", paddingVertical: 1 }, style]}>
      <View
        style={{
          width: wing,
          height: wing,
          borderTopWidth: stroke,
          borderLeftWidth: stroke,
          borderColor: ink,
          transform: [{ rotate: "45deg" }, { translateY: size * 0.08 }],
        }}
      />
      <View
        style={{
          width: wing,
          height: wing,
          borderBottomWidth: stroke,
          borderRightWidth: stroke,
          borderColor: ink,
          transform: [{ rotate: "45deg" }, { translateY: -size * 0.08 }],
        }}
      />
    </View>
  );
}

/** Minimal trash bin outline, used for destructive Bot / schedule delete actions. */
export function TrashIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "danger");
  const stroke = Math.max(1.5, size * 0.095);
  return (
    <View style={[{ width: size, height: size, alignItems: "center", justifyContent: "center" }, style]}>
      <View style={{ width: size * 0.34, height: stroke, borderRadius: stroke, backgroundColor: ink, marginBottom: 1.5 }} />
      <View style={{ width: size * 0.84, height: stroke, borderRadius: stroke, backgroundColor: ink, marginBottom: 1.5 }} />
      <View
        style={{
          width: size * 0.62,
          height: size * 0.56,
          borderWidth: stroke,
          borderTopWidth: 0,
          borderBottomLeftRadius: Math.max(2, size * 0.14),
          borderBottomRightRadius: Math.max(2, size * 0.14),
          borderColor: ink,
          flexDirection: "row",
          justifyContent: "space-evenly",
          alignItems: "center",
          paddingVertical: 2,
        }}
      >
        <View style={{ width: stroke, height: "70%", borderRadius: stroke, backgroundColor: ink }} />
        <View style={{ width: stroke, height: "70%", borderRadius: stroke, backgroundColor: ink }} />
      </View>
    </View>
  );
}

/** ✎ A pencil: a rotated body with a pointed tip and a baseline. */
export function PencilIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "secondary");
  const stroke = Math.max(1.5, size * 0.095);
  const body = size * 0.24;
  return (
    <View style={[{ width: size, height: size, alignItems: "center", justifyContent: "center" }, style]}>
      <View style={{ width: body, height: size * 0.66, borderWidth: stroke, borderColor: ink, borderTopLeftRadius: body / 2,
        borderTopRightRadius: body / 2, borderBottomLeftRadius: 1, borderBottomRightRadius: 1,
        transform: [{ translateY: -size * 0.04 }, { rotate: "45deg" }] }} />
      <View style={{ position: "absolute", left: size * 0.08, bottom: size * 0.08, width: size * 0.42, height: stroke, borderRadius: stroke, backgroundColor: ink }} />
    </View>
  );
}

/** Padlock outline, used for expired/locked inline Mac screen preview cards. */
export function LockIcon({ size = 16, color, style }: IconProps) {
  const ink = useIconColor(color, "tertiary");
  const stroke = Math.max(1.4, size * 0.1);
  const shackleWidth = size * 0.44;
  const shackleHeight = size * 0.34;
  const bodyWidth = size * 0.72;
  const bodyHeight = size * 0.48;
  return (
    <View style={[{ width: size, height: size, alignItems: "center", justifyContent: "center" }, style]}>
      <View
        style={{
          width: shackleWidth,
          height: shackleHeight,
          borderWidth: stroke,
          borderBottomWidth: 0,
          borderTopLeftRadius: shackleWidth / 2,
          borderTopRightRadius: shackleWidth / 2,
          borderColor: ink,
          marginBottom: -stroke * 0.5,
        }}
      />
      <View
        style={{
          width: bodyWidth,
          height: bodyHeight,
          borderWidth: stroke,
          borderColor: ink,
          borderRadius: Math.max(2, size * 0.14),
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <View
          style={{
            width: Math.max(2, stroke * 1.1),
            height: Math.max(3, bodyHeight * 0.32),
            borderRadius: stroke,
            backgroundColor: ink,
          }}
        />
      </View>
    </View>
  );
}
