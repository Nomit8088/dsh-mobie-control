import { useState } from "react";

import { inputTrigger, replaceTrigger, type InputSelection, type InputTrigger } from "../../chat/input-trigger.ts";
import type { SuggestionSource } from "../codex/ComposerSuggestions.tsx";

export function useComposerTrigger(value: string, enabled: boolean, defaultSource: SuggestionSource) {
  const [focused, setFocused] = useState(false);
  const [selection, setSelection] = useState<InputSelection>({ start: 0, end: 0 });
  const [cursor, setCursor] = useState<InputSelection>();
  const [tab, setTab] = useState<{ start: number; source: SuggestionSource }>();
  const [dismissed, setDismissed] = useState<{ value: string; end: number }>();
  const found = enabled && focused ? inputTrigger(value, cursor ?? selection) : null;
  const trigger = found && (dismissed?.value !== value || dismissed.end !== found.end) ? found : null;

  return {
    trigger,
    source: trigger && trigger.start === tab?.start ? tab.source : defaultSource,
    setSource(source: SuggestionSource) {
      if (trigger) setTab({ start: trigger.start, source });
    },
    dismiss() {
      if (trigger) setDismissed({ value, end: trigger.end });
    },
    onChange(next: string) {
      setDismissed(undefined);
      setCursor(undefined);
      if (tab && next[tab.start] !== "/") setTab(undefined);
    },
    replace(at: InputTrigger, insert: string, finish = false) {
      const end = at.start + insert.length;
      const next = replaceTrigger(value, at, insert);
      setDismissed(finish ? { value: next, end } : undefined);
      setCursor({ start: end, end });
      setTab(undefined);
      return next;
    },
    input: {
      selection: cursor,
      onSelectionChange(next: InputSelection) {
        setSelection(next);
        if (next.start === cursor?.start && next.end === cursor.end) setCursor(undefined);
        if (dismissed && next.end !== dismissed.end) setDismissed(undefined);
      },
      onFocusChange(next: boolean) {
        setFocused(next);
        if (!next) setCursor(undefined);
      },
    },
  };
}
