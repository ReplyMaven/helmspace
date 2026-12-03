import { useCallback, useEffect, useRef, useState } from 'react';
import { copyText } from '../lib';
import { toast } from '../toast';

/**
 * Copies text for a Copy button that says Copied for a moment. `what` names the thing ("link", "token"): the failure
 * toast says to select it, and `copied` is the `what` of the last copy, so one of several buttons knows it was the one.
 */
export function useCopy({ resetMs = 2000 }: { resetMs?: number } = {}) {
  // A new object per copy, so copying again restarts the timer.
  const [last, setLast] = useState<{ what: string } | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    if (!last) return;
    const t = window.setTimeout(() => setLast(null), resetMs);
    return () => window.clearTimeout(t);
  }, [last, resetMs]);

  const copy = useCallback(async (text: string, what = 'text'): Promise<boolean> => {
    const ok = await copyText(text);
    if (!ok) toast(`Could not copy. Select the ${what} and copy it yourself.`);
    if (alive.current) setLast(ok ? { what } : null);
    return ok;
  }, []);

  return { copied: last?.what ?? null, copy };
}
