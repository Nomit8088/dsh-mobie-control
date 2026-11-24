import { useEffect, useRef, useState } from "react";

import type { InputTrigger } from "../../chat/input-trigger.ts";

interface ReferenceCandidate {
  kind: "file" | "directory" | "session";
  label: string;
  mention: string;
}
type ReferenceResult = { available: true; candidates: readonly ReferenceCandidate[] } | { available: false };
const NO_CANDIDATES: readonly ReferenceCandidate[] = [];

export function useComposerReferences(trigger: InputTrigger | null, scope: string, available: boolean,
  load: (query: string, quoted: boolean, signal: AbortSignal) => Promise<ReferenceResult>) {
  const reference = trigger?.mark === "@" ? trigger : null;
  const query = reference?.query;
  const quoted = reference?.quoted === true;
  const key = reference && available ? JSON.stringify([scope, query, quoted]) : null;
  const loadLatest = useRef(load);
  loadLatest.current = load;
  const [result, setResult] = useState<{ key: string; value?: ReferenceResult; error?: true }>();
  useEffect(() => {
    if (key === null || query === undefined) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void loadLatest.current(query, quoted, controller.signal).then(value => {
        if (!controller.signal.aborted) setResult({ key, value });
      }).catch(() => {
        if (!controller.signal.aborted) setResult({ key, error: true });
      });
    }, 140);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [key, query, quoted]);

  const visible = key !== null && result?.key === key ? result : undefined;
  return {
    candidates: visible?.value?.available ? visible.value.candidates : NO_CANDIDATES,
    loading: key !== null && visible === undefined,
    message: !available || visible?.value?.available === false ? "此会话暂未提供引用候选" :
      visible?.error ? "暂时无法读取引用候选" : visible?.value?.available && visible.value.candidates.length === 0 ? "没有匹配的引用" : undefined,
  };
}
