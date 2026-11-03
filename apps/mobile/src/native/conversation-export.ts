import type { DshMobileNativeApi } from "../../modules/dsh-mobile-native/index.ts";
import type { ConversationExportRuntime } from "../contracts/conversation-export.ts";
import { createConversationExportRuntime } from "../chat/conversation-export.ts";

/** Bootstrap adapter: a JS update cannot assume the installed APK contains the new methods. */
export function createAppConversationExport(native: Pick<DshMobileNativeApi, "conversationExportPrepare" | "conversationExport">): ConversationExportRuntime {
  return createConversationExportRuntime({
    ...(typeof native.conversationExportPrepare === "function" && typeof native.conversationExport === "function" ? {
      native: { prepare: () => native.conversationExportPrepare!(), export: markdown => native.conversationExport!(markdown) },
    } : {}),
  });
}
