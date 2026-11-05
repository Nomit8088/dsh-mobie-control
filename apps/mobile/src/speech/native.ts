import type { DshMobileNativeModule } from "../../modules/dsh-mobile-native/index.ts";
import type { SpeechInput } from "../contracts/speech.ts";
import { createSpeechInput } from "./runtime.ts";

/** Optional native methods let JS updates on older APKs show an explicit unavailable state. */
export function createNativeSpeechInput(native: Partial<DshMobileNativeModule>): SpeechInput {
  if (typeof native.speechCapabilities !== "function" || typeof native.speechRequestPermission !== "function" ||
    typeof native.speechStart !== "function" || typeof native.speechStop !== "function" ||
    typeof native.speechCancel !== "function" || typeof native.addListener !== "function") return createSpeechInput();
  return createSpeechInput({
    capabilities: () => native.speechCapabilities!(),
    requestPermission: () => native.speechRequestPermission!(),
    start: id => native.speechStart!(id),
    stop: id => native.speechStop!(id),
    cancel: id => native.speechCancel!(id),
    subscribe(listener) { const subscription = native.addListener!("onSpeechEvent", listener); return () => subscription.remove(); },
  });
}
