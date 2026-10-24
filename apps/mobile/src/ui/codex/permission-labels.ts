/**
 * Localized copy for DSH permission presets.
 *
 * Why this mapping lives in the App:
 * The bridge forwards the Host permission catalog verbatim (`option.name`), and
 * DSH's own default presets are *named after their machine values*
 * (`"workspace-write"`, `"danger-full-access"`), so the phone would otherwise
 * render `权限 · workspace-write`. The desktop client does not receive Chinese
 * either: it maps the preset **id** to a locale key in the frontend
 * (`dsh-client-ui-permission-presets` → `PRESET_LABEL_KEYS`) and only shows the
 * Host name when the Host actually renamed the preset. This module mirrors that
 * rule, so both surfaces show the same Chinese labels without a protocol change.
 *
 * Host copy always wins: a renamed preset (custom Chinese or any other name) is
 * rendered exactly as the Host sent it, never replaced by our built-ins.
 *
 * Pure constants and pure functions — no React import — so Node can unit test
 * the whole mapping (see apps/mobile/test/ui.permission-labels.test.mjs).
 */

/** Machine value of the read-only sandbox preset. */
export const PERMISSION_READ_ONLY = "read-only";
/** Machine value of the workspace-write sandbox preset. */
export const PERMISSION_WORKSPACE_WRITE = "workspace-write";
/** Machine value of the unrestricted sandbox preset; DSH gates it behind a risk confirmation. */
export const PERMISSION_FULL_ACCESS = "danger-full-access";
/** Machine value of the experimental same-model review preset (only present while its plugin is live). */
export const PERMISSION_AUTO_REVIEW = "auto";

/** Line-icon family the UI should draw for a preset (icons.tsx exports one per value). */
export type PermissionPresetGlyph = "shield-check" | "shield-edit" | "shield-alert" | "auto";

/**
 * The three shipped presets, in DSH's own order. `auto` is deliberately absent:
 * it only exists while the Host advertises it, so it must never be invented by
 * the fallback list.
 */
export const BUILT_IN_PERMISSION_PRESET_IDS = [
  PERMISSION_READ_ONLY,
  PERMISSION_WORKSPACE_WRITE,
  PERMISSION_FULL_ACCESS,
] as const;

interface PermissionPresetCopy {
  /** Product label, matching the desktop zh dictionary. */
  label: string;
  /** DSH's stock English preset name; a Host name equal to this is not customisation. */
  name: string;
  /** Product description: which files may change and whether a human is asked. */
  description: string;
  /** DSH's stock English description; it adds nothing once the localized copy is shown. */
  defaultDescription?: string;
  glyph: PermissionPresetGlyph;
  badge?: string;
}

const PRESETS: Readonly<Record<string, PermissionPresetCopy>> = {
  [PERMISSION_READ_ONLY]: {
    label: "仅可查看",
    name: "Read Only",
    description: "只能读取工作区里的文件，不能改动它们；写入或越界的操作会先请求你确认。",
    glyph: "shield-check",
  },
  [PERMISSION_WORKSPACE_WRITE]: {
    label: "工作区内修改",
    name: "Workspace Write",
    description: "可以直接在工作区和允许的临时目录里改文件、运行命令；超出这个范围的操作需要你逐次确认。",
    defaultDescription:
      "Write inside the workspace and permitted temporary directories; wider retries require approval.",
    glyph: "shield-edit",
  },
  [PERMISSION_FULL_ACCESS]: {
    label: "完全权限",
    name: "Full access",
    description:
      "放开沙箱，可以读写电脑上的任意位置。审批策略为「从不询问」，需要审批的操作会被直接拒绝，请只在你信任当前任务时使用。",
    defaultDescription: "Full file access without approval prompts.",
    glyph: "shield-alert",
  },
  [PERMISSION_AUTO_REVIEW]: {
    label: "自动审查",
    name: "Auto review",
    description:
      "不使用沙箱，但每次工具调用前会由同一个模型先审查，被拦下的操作仍交给你决定；实验性功能，可能误判并多消耗 Token。",
    glyph: "auto",
    badge: "EXP",
  },
};

/** A preset the UI can render; `id` is the machine value sent back to the Host. */
export interface PermissionPresetRow {
  id: string;
  label: string;
  description?: string;
  glyph?: PermissionPresetGlyph;
  badge?: string;
}

/** One Host-advertised preset, as carried by `ControlCatalog.permissions`. */
export interface HostPermissionOption {
  id: string;
  label?: string;
  description?: string;
}

/** Copy used by the confirmation step; the caller appends its scope note. */
export interface PermissionPresetConfirmation {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  /** Platform hint for destructive styling. */
  danger: boolean;
}

function trimmed(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const text = value.trim();
  return text === "" ? undefined : text;
}

function presetOf(id: string | undefined): PermissionPresetCopy | undefined {
  return id === undefined ? undefined : PRESETS[id];
}

/**
 * Convert a conventional kebab-case preset name into title case.
 *
 * Matches the desktop helper byte for byte: only names made of lowercase
 * alphanumeric words are converted, everything else (already-formatted names,
 * CJK, mixed case) is returned unchanged.
 */
export function displayPresetName(name: string): string {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) return name;
  return name
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/**
 * Display label for a permission preset.
 *
 * The localized label is used only while the Host name carries no information of
 * its own: absent, equal to the machine value, or equal to DSH's stock English
 * name. Any other Host name (a renamed preset, a custom Chinese label, a build
 * that localizes on the Host) is displayed as sent.
 */
export function permissionPresetLabel(id: string, hostName?: string): string {
  const value = trimmed(id) ?? "";
  const name = trimmed(hostName);
  const preset = presetOf(value);
  if (value === "" && name === undefined) return "未提供";
  if (preset !== undefined && (name === undefined || name === value || name === preset.name)) return preset.label;
  return displayPresetName(name ?? value);
}

/** Short tag shown next to the label; only the experimental auto preset has one. */
export function permissionPresetBadge(id: string): string | undefined {
  return presetOf(id)?.badge;
}

/** Line-icon family for a preset; unknown Host presets get no invented glyph. */
export function permissionPresetGlyph(id: string): PermissionPresetGlyph | undefined {
  return presetOf(id)?.glyph;
}

/**
 * Description for a permission preset.
 *
 * Built-in presets always use the localized product copy. A *custom* Host
 * description is kept as a more specific note behind it, while DSH's stock
 * English sentence is dropped because the localized line already says the same
 * thing. Unknown presets have no local copy, so they show the Host text only.
 */
export function permissionPresetDescription(id: string, hostDescription?: string): string | undefined {
  const preset = presetOf(id);
  const detail = trimmed(hostDescription);
  if (preset === undefined) return detail;
  if (detail === undefined || detail === preset.defaultDescription) return preset.description;
  return `${preset.description}（电脑端说明：${detail}）`;
}

/**
 * Confirmation copy for switching to a preset.
 *
 * The two risk-carrying presets keep an explicit gate (the full-access preset
 * drops the sandbox *and* sets the approval policy to `never`, so anything that
 * still needs approval is refused rather than auto-approved). The safe presets
 * keep the confirmation the screen already had, with plain Chinese copy.
 */
export function permissionPresetConfirmation(id: string, label?: string): PermissionPresetConfirmation {
  const localized = trimmed(label) ?? permissionPresetLabel(id);
  if (id === PERMISSION_FULL_ACCESS) {
    return {
      title: "确认启用完全权限？",
      message:
        "启用后智能体可以读写电脑上的任意位置，并且需要审批的操作会被直接拒绝而不是自动放行。请只在你信任当前任务时使用。",
      confirmLabel: "启用完全权限",
      cancelLabel: "取消",
      danger: true,
    };
  }
  if (id === PERMISSION_AUTO_REVIEW) {
    return {
      title: "确认启用自动审查（实验）？",
      message:
        "自动审查不使用沙箱：每次工具调用前由同一个模型先审查，审查拒绝的操作再由你决定是否放行。此功能仍属实验性，可能误放行或误拒绝，并会消耗额外 Token。",
      confirmLabel: "启用自动审查",
      cancelLabel: "取消",
      danger: true,
    };
  }
  return {
    title: `切换到「${localized}」？`,
    message: permissionPresetDescription(id) ?? "电脑端将按此预设决定文件访问范围与审批策略。",
    confirmLabel: "确认切换",
    cancelLabel: "取消",
    danger: false,
  };
}

function rowFor(id: string, host: HostPermissionOption | undefined): PermissionPresetRow {
  const description = permissionPresetDescription(id, host?.description);
  const glyph = permissionPresetGlyph(id);
  const badge = permissionPresetBadge(id);
  return {
    id,
    label: permissionPresetLabel(id, host?.label),
    ...(description === undefined ? {} : { description }),
    ...(glyph === undefined ? {} : { glyph }),
    ...(badge === undefined ? {} : { badge }),
  };
}

/**
 * Render rows for the permission picker.
 *
 * The Host catalog stays authoritative: its options are shown (localized) in the
 * desktop order — the three shipped presets first, then everything else
 * (`auto`, host-only presets) in Host order. When the Host advertised nothing
 * yet, the three shipped presets are shown from local copy so the sheet still
 * explains the modes; those rows are disabled by the caller because switching is
 * unavailable without a catalog.
 */
export function permissionPresetRows(hostOptions?: readonly HostPermissionOption[] | null): PermissionPresetRow[] {
  const hostById = new Map<string, HostPermissionOption>();
  for (const option of hostOptions ?? []) {
    const id = trimmed(option.id);
    if (id === undefined || hostById.has(id)) continue;
    hostById.set(id, option);
  }
  const rows: PermissionPresetRow[] = [];
  for (const id of BUILT_IN_PERMISSION_PRESET_IDS) {
    if (hostById.size > 0 && !hostById.has(id)) continue;
    rows.push(rowFor(id, hostById.get(id)));
  }
  for (const [id, option] of hostById) {
    if ((BUILT_IN_PERMISSION_PRESET_IDS as readonly string[]).includes(id)) continue;
    rows.push(rowFor(id, option));
  }
  return rows;
}
