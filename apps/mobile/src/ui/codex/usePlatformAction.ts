import { useCallback, useEffect, useRef, useState } from "react";

/** Keep a single action in flight and discard results after the owning screen changes. */
export function usePlatformAction(owner: object) {
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    setBusy(false);
    setNotice("");
    return () => { pending.current?.abort(); pending.current = null; };
  }, [owner]);
  const run = useCallback((action: (signal: AbortSignal) => Promise<string | void>) => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setNotice("");
    void action(controller.signal).then(message => {
      if (message && !controller.signal.aborted) setNotice(message);
    }).catch(() => {
      if (!controller.signal.aborted) setNotice("操作未完成，请重试");
    }).finally(() => {
      if (pending.current !== controller) return;
      pending.current = null;
      setBusy(false);
    });
  }, []);
  return { busy, notice, run };
}
