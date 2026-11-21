import { previewMode, type PreviewMode } from "./model.ts";
import type { ViewerMode } from "./viewer/model.ts";

/** Viewer modes the session sheet can render from the original deliverable bytes. PDF stays on the existing read path. */
export type RenderedDeliverableMode = Exclude<ViewerMode, "pdf">;

/** Plain text uses the code viewer. Office and download-only files are not original-byte renders. */
export function viewableDeliverableMode(name: string, kind?: string): RenderedDeliverableMode | null {
  const mode = previewMode(name, kind);
  if (mode === "text") return "code";
  if (mode === "markdown" || mode === "html" || mode === "code" || mode === "image" || mode === "spreadsheet") return mode;
  return null;
}

/** Which full-file read the session sheet should start. Null means download only. */
export function deliverablePreviewAction(name: string, kind: string | undefined, caps: readonly string[]): "view" | "pdf" | null {
  const mode: PreviewMode = previewMode(name, kind);
  if (mode === "pdf") return "pdf";
  if (mode === "office") return caps.includes("file/preview") ? "pdf" : null;
  return viewableDeliverableMode(name, kind) === null ? null : "view";
}

/** Encode a viewer-normalized relative path once per segment, leaving slashes intact. */
export function resourceRelativePath(path: string): string {
  return path.split("/").map((segment) => encodeURIComponent(segment)).join("/");
}
