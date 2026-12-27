import { View, type StyleProp, type ViewStyle } from "react-native";
import Svg, { Path } from "react-native-svg";
import { useCodexColors } from "./tokens.ts";

export interface IconProps {
  size?: number;
  color?: string;
  style?: StyleProp<ViewStyle>;
}

type Ink = "text" | "textSecondary" | "textTertiary" | "danger" | "invert";

// One 24-unit drawing grid for the app. The parent action supplies its own
// accessible name and hit area. Keep even the smallest strokes at least 1 dp.
function glyph(d: string, defaultSize = 18, role: Ink = "textSecondary", solid = false) {
  return function Icon({ size = defaultSize, color, style }: IconProps) {
    const colors = useCodexColors();
    const ink = color ?? colors[role];
    const stroke = Math.max(24 / size, size <= 16 ? 1.92 : 1.8);
    return <Svg width={size} height={size} viewBox="0 0 24 24" style={style}
      pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants">
      <Path d={d} stroke={solid ? "none" : ink} fill={solid ? ink : "none"}
        strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>;
  };
}

const ring = "M21.3 12a9.3 9.3 0 1 1-18.6 0 9.3 9.3 0 1 1 18.6 0Z";
const shield = "M12 2.3 20 5.5v6c0 5.4-5.1 9-8 10.3-2.9-1.3-8-4.9-8-10.3v-6Z";
const windowFrame = "M5.4 3.3h13.2q3 0 3 3v11.4q0 3-3 3H5.4q-3 0-3-3V6.3q0-3 3-3Z";
const bubble = "M7 17H5a3 3 0 0 1-3-3V6q0-3 3-3h14q3 0 3 3v8q0 3-3 3h-6l-6 4Z";
const grid = "M3 3h7v7H3ZM14 3h7v7h-7ZM3 14h7v7H3Z";
const star = "M12 2l3.2 6.3 6.9 1-5 4.9 1.2 6.8-6.3-3.3L5.7 21l1.2-6.8-5-4.9 6.9-1Z";

export const MenuIcon = glyph("M3 6h18M3 12h14M3 18h18", 18, "text");
export const SidebarIcon = glyph(windowFrame + "M9 4v16", 18, "text");
export const SearchIcon = glyph("M17.2 10.4a6.8 6.8 0 1 1-13.6 0 6.8 6.8 0 1 1 13.6 0ZM16 16l5 5", 18, "text");
export const SlashIcon = glyph("M7 21 17 3");
export const PlusIcon = glyph("M12 3v18M3 12h18");
export const MinusIcon = glyph("M3 12h18");
export const GridIcon = glyph(grid + "M14 14h7v7h-7Z");
export const ConnectorsIcon = glyph(grid + "M17.5 14v7M14 17.5h7", 18, "text");
export const ChevronDownIcon = glyph("M4 8l8 8 8-8", 12);
export const ChevronRightIcon = glyph("M8 4l8 8-8 8", 12, "textTertiary");
export const ChevronLeftIcon = glyph("M16 4l-8 8 8 8", 14, "text");
export const CloseIcon = glyph("M5 5l14 14M5 19 19 5", 14);
export const CircleCloseIcon = glyph(ring + "M9 9l6 6M9 15l6-6", 18, "text");
export const MoreIcon = glyph("M4 10.3a1.7 1.7 0 1 1 0 3.4 1.7 1.7 0 0 1 0-3.4ZM12 10.3a1.7 1.7 0 1 1 0 3.4 1.7 1.7 0 0 1 0-3.4ZM20 10.3a1.7 1.7 0 1 1 0 3.4 1.7 1.7 0 0 1 0-3.4Z", 20, "text", true);
export const SlidersIcon = glyph("M3 6h3m4 0h11M3 12h10m4 0h4M3 18h4m4 0h10M6 6a2 2 0 1 1 4 0 2 2 0 1 1-4 0ZM13 12a2 2 0 1 1 4 0 2 2 0 1 1-4 0ZM7 18a2 2 0 1 1 4 0 2 2 0 1 1-4 0Z", 18, "text");
export const SortIcon = glyph("M3 5h9M3 11h7M3 17h4M17 4v16m-4-4 4 4 4-4");
export const SwapVerticalIcon = glyph("M7 9l5-5 5 5M7 15l5 5 5-5", 12, "textTertiary");
export const GripIcon = glyph([6, 12, 18].map(y => `M9 ${y}h.3M15 ${y}h.3`).join(""), 18, "textTertiary");
export const InboxIcon = glyph("M3 12l3-8h12l3 8v6q0 2-2 2H5q-2 0-2-2ZM3 12h5l2 3h4l2-3h5", 18, "text");
export const ArrowUpIcon = glyph("M12 20V4M5 11l7-7 7 7", 18, "invert");
export const QueueIcon = glyph("M3 5h15M3 10h6M3 15h4M22 15.3a5.8 5.8 0 1 1-11.6 0 5.8 5.8 0 1 1 11.6 0ZM16 12.7v2.8l2 1.2");
export const InterveneIcon = glyph("M4 19v-6a6 6 0 0 1 6-6h10m-5-5 5 5-5 5M10 17h11m-11 4h7");
export const DraftIcon = glyph("M5 3h14l2 13v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3ZM3.5 15h5l1.7 2h3.6l1.7-2h5M12 6v6m-3-3 3 3 3-3");
export const MicIcon = glyph("M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0ZM5 11a7 7 0 0 0 14 0m-7 7v4m-3 0h6", 18, "text");
export const WaveIcon = glyph("M3 10v4m4.5-9v14M12 2v20m4.5-15v10M21 9v6");
export const StopIcon = glyph("M6 2h12q4 0 4 4v12q0 4-4 4H6q-4 0-4-4V6q0-4 4-4Z", 14, "danger", true);
export const PauseIcon = glyph(ring + "M9.5 8v8M14.5 8v8");
export const PlayIcon = glyph("M6 4q0-2 2-1l12 8q1.5 1 0 2L8 21q-2 1-2-1Z", 18, "textSecondary", true);
export const ChatBubbleIcon = glyph(bubble + "M7 8h10M7 12h6", 16);
export const QuoteIcon = glyph(bubble + "M11 7Q8 8 9 12M16 7q-3 1-2 5");
export const ThinkIcon = glyph("M9 17a4.8 4.8 0 0 1-3-9 7 7 0 0 1 13 1 4.2 4.2 0 0 1-1 8ZM6 19h.2M3 22h.2", 16);
export const TerminalPromptIcon = glyph(windowFrame + "M7 8l4 4-4 4m6-1h4", 16);
export const CodeBracketsIcon = glyph("M7 6l-5 6 5 6M17 6l5 6-5 6M10 20l4-16", 16);
export const SparkIcon = glyph("M10 3q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9ZM19 2v6m-3-3h6", 16);
export const StarIcon = glyph(star, 16, "textSecondary", true);
export const PersonGroupIcon = glyph("M12.6 8a3.6 3.6 0 1 1-7.2 0 3.6 3.6 0 1 1 7.2 0ZM2 20v-2a7 4 0 0 1 14 0v2M16 5q6 3 0 6m2 4q4 1 4 5");

export const RefreshIcon = glyph("M3 5v6h6M3.6 10a8.8 8.8 0 1 1 .8 6", 16);
export const SyncIcon = glyph("M4 9a8.4 8.4 0 0 1 15-2l2 2V3m0 6h-6M20 15a8.4 8.4 0 0 1-15 2l-2-2v6m0-6h6");
export const OfflineIcon = glyph("M3 3l18 18M2 9q2-2 5-2.5m4-1A14 14 0 0 1 22 9M5.5 13q3-3 7-2m4 1 2 1M9 16q3-2.7 6 0M12 20h.1");
export const InfoIcon = glyph(ring + "M12 7.5v.2M11 11.3h1.2v5.2h1", 16);
export const AlertCircleIcon = glyph(ring + "M12 7.2v5.6M12 16.2v.2", 16);
export const QuestionCircleIcon = glyph(ring + "M9 9a3 3 0 1 1 4.6 2.5Q12 12.4 12 13.5M12 16.6v.2", 16);
export const ClockIcon = glyph(ring + "M12 6.7V12l3.8 2.3", 14, "textTertiary");
export const SuccessIcon = glyph(ring + "M7.5 12.1l3 3.1 6-6.4");
export const CheckIcon = glyph("M4 12l5 5L20 6", 16, "text");
export const TimelineIcon = glyph("M3 4v16h18M7 6h6m-3 5h7m-3 5h7");
export const ListIcon = glyph("M9 6h12M9 12h12M9 18h12M4 6h.2M4 12h.2M4 18h.2");
export const ReceiptIcon = glyph("M9 4H7a2 2 0 0 0-2 2v14q0 2 2 2h10q2 0 2-2V6q0-2-2-2h-2M9 2h6v4H9ZM8.6 14l2.4 2.4 4.6-5.3");
export const ChecklistIcon = glyph("M3 6l1.5 1.5L7 4m4 2h10M3 12l1.5 1.5L7 10m4 2h10M3 18l1.5 1.5L7 16m4 2h10", 16);
export const ArchiveIcon = glyph("M3 4h18v5H3ZM5 9v10q0 1 1 1h12q1 0 1-1V9M10 13h4");
export const FolderIcon = glyph("M2 6q0-2 2-2h5l3 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2Z", 16);
export const FolderPlusIcon = glyph("M10 20H4q-2 0-2-2V6q0-2 2-2h5l3 3h8q2 0 2 2v2M17 13v9m-4.5-4.5h9", 16);
export const FileIcon = glyph("M13.5 2.5H6.8a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h10.4a2 2 0 0 0 2-2V8ZM13 3v5h5M9 12h6m-6 4h4", 16);
export const CopyIcon = glyph("M11 9h8q2 0 2 2v8q0 2-2 2h-8q-2 0-2-2v-8q0-2 2-2ZM5 15q-2 0-2-2V5q0-2 2-2h8q2 0 2 2v1", 16);
export const SaveIcon = glyph("M3 5q0-2 2-2h11l5 5v11q0 2-2 2H5q-2 0-2-2ZM7 3v6h9V3M7 21v-7h10v7", 16);
export const DownloadIcon = glyph("M12 2v13M7 10l5 5 5-5M4 16v3q0 2 2 2h12q2 0 2-2v-3");
export const FitIcon = glyph("M3 9V4h5M3 15v5h5M21 9V4h-5M21 15v5h-5M7 12h10");
export const PinIcon = glyph("M7 4h10l-1 8 3 3H5l3-3-1-8ZM12 15v7", 16);
export const ForkIcon = glyph("M6 7v10m0-2q0-4 6-4t6-4M4 5a2 2 0 1 1 4 0 2 2 0 1 1-4 0ZM16 5a2 2 0 1 1 4 0 2 2 0 1 1-4 0ZM4 19a2 2 0 1 1 4 0 2 2 0 1 1-4 0Z", 16);
export const TrashIcon = glyph("M3 6h18m-13 0V3h8v3m-11 0 1 14q0 1 1 1h10q1 0 1-1l1-14M10 10v7m4-7v7", 16, "danger");
export const PencilIcon = glyph("M4 16 16 4q2-2 4 0t0 4L8 20l-5 1ZM14 6l4 4", 16);

export const ShieldIcon = glyph(shield, 20);
export const PermissionDefaultIcon = ShieldIcon;
export const PermissionReadOnlyIcon = glyph(shield + "M8.6 11.5l2.3 2.4 4.8-5", 20);
export const PermissionWorkspaceWriteIcon = glyph(shield + "M9 14l.3-2 5-5 2 2-5 5-2.3.3Z", 20);
export const PermissionFullAccessIcon = glyph(shield + "M12 7v5M12 15.2v.2", 20);
export const PermissionAutoReviewIcon = glyph(shield + "M12 6q.6 4 4.4 5-3.8.8-4.4 5-.6-4.2-4.4-5Q11.4 10 12 6Z", 20);
export const LockIcon = glyph("M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2ZM7 10V7a5 5 0 1 1 10 0v3M12 14v3", 16, "textTertiary");
export const EyeIcon = glyph("M2 12q10-16 20 0-10 16-20 0ZM9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0Z");
export const EyeOffIcon = glyph("M3 3l18 18M6.7 6.7Q4 8 2 12q6 9.6 13 7M10 4.2Q16 3 22 12q-.8 1.5-3 3.7M9 9a4 4 0 0 0 6 6");
export const LaptopIcon = glyph("M4 15V5q0-1 1-1h14q1 0 1 1v10ZM2 19h20", 16);
export const MonitorIcon = glyph("M4 3h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V5q0-2 2-2ZM8 21h8m-4-4v4");
export const ServerIcon = glyph("M3 3h18v7H3ZM3 14h18v7H3ZM7 6.5h.2M7 17.5h.2");
export const ControlIcon = glyph("M10 17H4q-2 0-2-2V5q0-2 2-2h16q2 0 2 2v7M6 21h5m-2-4v4M13 10l9 5-4 1 2.5 4.5L18 22l-2.5-4.5-2.5 3Z");
export const HandIcon = glyph("M7.7 14V5.4a1.65 1.65 0 1 1 3.3 0v5.1V3.7a1.65 1.65 0 1 1 3.3 0V11 5.3a1.65 1.65 0 0 1 3.3 0V12 8a1.65 1.65 0 0 1 3.3 0v6a8 8 0 0 1-14 5L2.6 13C1 10 4 9 5.4 10.6L7.7 14Z");
export const EmergencyStopIcon = glyph("M8 2h8l6 6v8l-6 6H8l-6-6V8ZM9 9h6v6H9Z", 18, "danger");
export const PhoneIcon = glyph("M8 2h8q2 0 2 2v16q0 2-2 2H8q-2 0-2-2V4q0-2 2-2ZM11 18.5h2");
export const MailIcon = glyph("M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2ZM3 7l9 6 9-6", 16);
export const GearIcon = glyph("M10 2h4l.7 2.6 2 .9 2.5-1.2 2.2 3.6-2 2.1v4l2 2.1-2.2 3.6-2.5-1.2-2 .9L14 22h-4l-.7-2.6-2-.9-2.5 1.2-2.2-3.6 2-2.1v-4l-2-2.1 2.2-3.6 2.5 1.2 2-.9ZM8.5 12a3.5 3.5 0 1 0 7 0 3.5 3.5 0 1 0-7 0Z", 16);
export const PowerIcon = glyph("M12 2v9M7 5a9 9 0 1 0 10 0", 16, "danger");
export const CameraIcon = glyph("M4 7h3l2-3h6l2 3h3q2 0 2 2v9q0 2-2 2H4q-2 0-2-2V9q0-2 2-2ZM8 13a4 4 0 1 0 8 0 4 4 0 1 0-8 0Z", 16);
export const GalleryIcon = glyph(windowFrame + "M7.4 9a1.6 1.6 0 1 1 3.2 0 1.6 1.6 0 1 1-3.2 0ZM3 18l5-4 3 2 5-5 5 5", 16);
export const KeyboardIcon = glyph("M2 5h20v14H2ZM6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1M10 12h.1M14 12h.1M18 12h.1M8 15h8", 16);
export const GlobeIcon = glyph(ring + "M3 12h18M12 3q-8 9 0 18 8-9 0-18Z", 16);
export const BellIcon = glyph("M5 10a7 7 0 0 1 14 0v3l2 4H3l2-4ZM10 20a2.2 2.2 0 0 0 4 0");
export const SunIcon = glyph("M7.8 12a4.2 4.2 0 1 0 8.4 0 4.2 4.2 0 1 0-8.4 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1");
export const GoalIcon = glyph(ring + "M9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0Z");

export function DotIcon({ size = 6, color, style }: IconProps) {
  const colors = useCodexColors();
  return <View accessible={false} style={[{ width: size, height: size, borderRadius: size / 2,
    backgroundColor: color ?? colors.textTertiary }, style]} />;
}
