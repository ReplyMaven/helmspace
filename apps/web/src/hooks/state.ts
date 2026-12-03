import { useCallback, useSyncExternalStore, type SetStateAction } from 'react';

/** Values kept for the session (until the page reloads), by key. */
const session = new Map<string, unknown>();
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/**
 * State that outlives the component for the session: coming back to a list keeps its folded groups as they were.
 * Components using the same key share it. `init` is used the first time the key is read.
 */
export function useSessionState<T>(key: string, init: T | (() => T)): readonly [T, (next: SetStateAction<T>) => void] {
  if (!session.has(key)) session.set(key, typeof init === 'function' ? (init as () => T)() : init);
  const value = useSyncExternalStore(subscribe, () => session.get(key) as T);
  const set = useCallback((next: SetStateAction<T>) => {
    const prev = session.get(key) as T;
    const v = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
    if (Object.is(v, prev)) return;
    session.set(key, v);
    for (const l of listeners) l();
  }, [key]);
  return [value, set] as const;
}

/** What a query's place on screen shows. */
export type QueryView = 'loading' | 'error' | 'empty' | 'ready';

/**
 * Which state a query renders in. An error replaces the content only when there is none: a failed refetch keeps what
 * is on screen. Without `isEmpty`, an empty array counts as empty.
 */
export function useQueryView<D>(q: { data?: D; error: unknown; isPending: boolean }, isEmpty?: (d: D) => boolean): QueryView {
  if (q.data === undefined) return q.error ? 'error' : q.isPending ? 'loading' : 'empty';
  const empty = isEmpty ? isEmpty(q.data) : Array.isArray(q.data) && q.data.length === 0;
  return empty ? 'empty' : 'ready';
}
