import { randomUUID } from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import { AppState } from "react-native";
import { getNativeModule } from "../../modules/dsh-mobile-native/index.ts";
import { writePickedFile, writePickedTempFile } from "./save-to-phone.ts";
import type { OutcomeBytes } from "../chat/dispatch-outcome.ts";
import { inferAttachmentMimeType } from "../chat/private-attachments.ts";
import { resourceMime } from "./model.ts";
import type { PreviewFile } from "../ui/codex/DeliverablePreview.tsx";

export function exportOutcome(file: PreviewFile & { derived?: boolean }) {
  const name = file.derived ? `${file.name}.pdf` : file.name;
  const mime = inferAttachmentMimeType(name) ?? (file.mode === "html" ? "text/html" : file.mode === "code" ? "text/plain" : resourceMime(name));
  return { name, mime };
}

export async function pickOutcomeFolder() {
  const directory = await Directory.pickDirectoryAsync().catch(error => {
    if (error?.code === "ERR_PICKER_CANCELLED" || error?.message?.includes("file picker was cancelled")) return null;
    throw error;
  });
  // Android may resolve the activity result before the JS foreground listener has run.
  if (AppState.currentState !== "active") await new Promise<void>((resolve, reject) => {
    const subscription = AppState.addEventListener("change", state => {
      if (state !== "active") return;
      subscription.remove(); clearTimeout(timer); resolve();
    });
    const timer = setTimeout(() => { subscription.remove(); reject(new Error("请回到应用后重新保存")); }, 5000);
  });
  if (!directory) return null;
  return async (file: OutcomeBytes, current: () => boolean) => {
    const { name, mime } = exportOutcome(file);
    if (file.tempFileUri) await writePickedTempFile(directory, name, file.tempFileUri, mime, current);
    else writePickedFile(directory, name, file.bytes, mime);
  };
}

/** The native chooser can only expose a random, read-only cache copy. Never pass it a path or a host URI. */
export async function shareOutcome(file: PreviewFile & { derived?: boolean }, current: () => boolean) {
  const native = getNativeModule();
  if (!native.shareOutcome) throw new Error("请保存到手机后分享");
  if (!current()) return;
  const directory = new Directory(Paths.cache, "cetus-share");
  directory.create({ idempotent: true });
  const token = randomUUID();
  const item = new File(directory, token);
  const { name, mime } = exportOutcome(file);
  try {
    item.create();
    item.write(file.bytes);
    if (!current()) { item.delete(); return; }
    await native.shareOutcome(token, name, mime, Date.now() + 2500);
  } catch {
    if (item.exists) item.delete();
    throw new Error("暂时无法分享此文件");
  }
}
