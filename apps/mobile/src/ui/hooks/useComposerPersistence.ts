import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { chatDraftKey, type ChatDraftScope, type ChatDraftStore, type SavedChatDraft } from "../../store/chat-drafts.ts";
import { createComposerPersistence, type ComposerPersistence } from "../../store/composer-persistence.ts";

export function useComposerPersistence(options: {
  store?: ChatDraftStore;
  scope: ChatDraftScope | null;
  seed?: SavedChatDraft;
  restore(text: string): void;
  error(): void;
}) {
  const key = options.scope ? chatDraftKey(options.scope) : "";
  const callbacks = useRef(options);
  callbacks.current = options;
  const renderOwner = useRef({ key, store: options.store });
  renderOwner.current = { key, store: options.store };
  const missingAttachments = useRef(false);
  const controller = useRef<{ key: string; value: ComposerPersistence } | null>(null);
  const [readyKey, setReadyKey] = useState("");
  const [attachmentWarning, setAttachmentWarning] = useState(false);
  useEffect(() => {
    if (!options.store || !options.scope) { setReadyKey(key); setAttachmentWarning(false); return; }
    let current = true;
    const ownsRender = () => current && renderOwner.current.key === key && renderOwner.current.store === options.store;
    const value = createComposerPersistence({ store: options.store, scope: options.scope, seed: options.seed,
      restore(saved) {
        if (ownsRender()) {
          missingAttachments.current = saved.hasAttachments;
          callbacks.current.restore(saved.text);
          setAttachmentWarning(saved.hasAttachments);
        }
      },
      error() { if (ownsRender()) callbacks.current.error(); },
    });
    controller.current = { key, value };
    missingAttachments.current = false;
    setAttachmentWarning(false);
    void value.ready.then(() => { if (ownsRender()) setReadyKey(key); });
    const listener = AppState.addEventListener("change", (next) => {
      if (next !== "active") void value.flush().catch(() => undefined);
    });
    return () => { current = false; listener.remove(); value.dispose(); if (controller.current?.value === value) controller.current = null; };
  }, [options.store, key]);
  return {
    ready: !options.store || options.scope === null || readyKey === key,
    attachmentWarning,
    update(text: string, hasAttachments: boolean) {
      if (hasAttachments) missingAttachments.current = false;
      if (controller.current?.key === key) controller.current.value.update(text, hasAttachments || missingAttachments.current);
      setAttachmentWarning(missingAttachments.current);
    },
    async beforeSend() { if (controller.current?.key === key) await controller.current.value.beforeSend(); },
    capture() { return controller.current?.key === key ? controller.current.value : undefined; },
  };
}
