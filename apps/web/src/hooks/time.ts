import { useCallback, useEffect, useRef, useState } from 'react';

/** A flag that `trigger` raises for `ms` (a "Saved" tick, a shake); triggering again restarts the time. */
export function useTimeoutFlag(ms: number): readonly [boolean, () => void] {
  const [on, setOn] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const trigger = useCallback(() => {
    window.clearTimeout(timer.current);
    setOn(true);
    timer.current = window.setTimeout(() => setOn(false), ms);
  }, [ms]);
  return [on, trigger] as const;
}

/** The value once it has stopped changing for `ms` (a search box's query). */
export function useDebouncedValue<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setSettled(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return settled;
}
