import type { ControlOption, ImageMediaType } from "@dsh-mobile/protocol";

export type PermissionIconKind = "read-only" | "workspace-write" | "full-access" | "auto-review" | "default" | "unknown";

const HIGH_RISK_PERMISSION_IDS = new Set([
  "danger-full-access",
  "full-access",
  "full_access",
  "unrestricted",
]);

export function isHighRiskPermissionPreset(id: string): boolean {
  const normalized = id.trim().toLowerCase();
  if (!normalized) return false;
  if (HIGH_RISK_PERMISSION_IDS.has(normalized)) return true;
  return /full[-_]?access|danger|unrestricted/.test(normalized);
}

export function permissionIconKind(id?: string): PermissionIconKind {
  if (!id) return "default";
  const normalized = id.trim().toLowerCase();
  if (!normalized || normalized === "default") return "default";
  if (isHighRiskPermissionPreset(normalized)) return "full-access";
  if (/^(?:read[-_]?only|sandbox[-_]?read(?:[-_]?only)?|ro)$/.test(normalized)) return "read-only";
  if (/^(?:workspace[-_]?write|write[-_]?workspace|sandbox[-_]?workspace[-_]?write)$/.test(normalized)) return "workspace-write";
  if (/^(?:auto[-_]?)?review$/.test(normalized)) return "auto-review";
  return "unknown";
}

export function permissionOptionLabel(id: string | undefined, options: readonly ControlOption[]): string {
  if (id === undefined) return "默认权限";
  return options.find((option) => option.id === id)?.label.trim() || id;
}

export function presetOptionLabel(id: string | undefined, options: readonly ControlOption[]): string {
  if (id === undefined) return "默认预设";
  return options.find((option) => option.id === id)?.label.trim() || id;
}

const IMAGE_EXTENSIONS: Record<ImageMediaType, { preferred: string; allowed: readonly string[] }> = {
  "image/png": { preferred: "png", allowed: ["png"] },
  "image/jpeg": { preferred: "jpg", allowed: ["jpg", "jpeg"] },
  "image/webp": { preferred: "webp", allowed: ["webp"] },
  "image/gif": { preferred: "gif", allowed: ["gif"] },
};

export function imageFilenameWithExt(name: string, mediaType: ImageMediaType): string {
  const base = name.replace(/^.*[\\/]/, "").replace(/[\u0000-\u001f\u007f]/g, "_").trim() || "image";
  const dot = base.lastIndexOf(".");
  const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
  const spec = IMAGE_EXTENSIONS[mediaType];
  if (spec.allowed.includes(ext)) return base;
  return `${base}.${spec.preferred}`;
}
