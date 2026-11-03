import type { ChatDraftScope, ChatDraftStore, SavedChatDraft } from "./chat-drafts.ts";

/** One composer lifetime. Hydration cannot overwrite typing; disposal flushes only edited text. */
export function createComposerPersistence(options: {
  store: ChatDraftStore;
  scope: ChatDraftScope;
  seed?: SavedChatDraft;
  restore(value: SavedChatDraft): void;
  error(): void;
  delayMs?: number;
}) {
  const { store, scope } = options;
  let active = true;
  let edited = false;
  let revision = 0;
  let value: SavedChatDraft = options.seed ?? { text: "", hasAttachments: false, createBlocked: false };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pendingSave: Promise<void> | undefined;
  const report = () => { if (active) options.error(); };
  function flush(): Promise<void> {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (!edited) return pendingSave ?? Promise.resolve();
    edited = false;
    const savingRevision = revision;
    const snapshot = value;
    const saving = (pendingSave ?? Promise.resolve()).catch(() => undefined)
      .then(() => store.saveContent(scope, snapshot.text, snapshot.hasAttachments))
      .catch((error: unknown) => {
        if (revision === savingRevision) edited = true;
        report(); throw error;
      }).finally(() => { if (pendingSave === saving) pendingSave = undefined; });
    pendingSave = saving;
    return saving;
  }
  const ready = options.seed ? Promise.resolve() : store.load(scope).then((saved) => {
    if (!active || revision > 0) return;
    value = saved; options.restore(saved);
  }).catch(() => { report(); });
  return {
    ready,
    update(text: string, hasAttachments: boolean) {
      if (!active) return;
      revision += 1;
      value = { ...value, text, hasAttachments }; edited = true;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => { void flush().catch(() => undefined); }, options.delayMs ?? 500);
    },
    flush,
    /** Call before dispatch; saved contents survive a failed/unknown send. */
    async beforeSend() { await ready; await flush(); },
    async sent(expectedText: string) {
      if (value.text.trim() !== expectedText.trim()) return;
      const sentRevision = revision;
      await pendingSave?.catch(report);
      if (revision !== sentRevision) return;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined; edited = false; revision += 1;
      value = { text: "", hasAttachments: false, createBlocked: false };
      await store.clear(scope, expectedText).catch(report);
    },
    dispose() { active = false; void flush().catch(() => undefined); },
  };
}
export type ComposerPersistence = ReturnType<typeof createComposerPersistence>;
