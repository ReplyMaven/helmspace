import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { keys, refreshActive, useWs, useWsMaybe } from '../data';
import { errorMessage, usePending } from '../lib';
import { toast } from '../toast';

/** False once the component has gone, so late results never set its state. */
function useAlive() {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  return alive;
}

export interface WsActionOptions {
  /** Toast on success. */
  ok?: string;
  /** Toast on failure when the error carries no message of its own. Default "Could not save. Try again." */
  fail?: string;
  /** Wait for what is on screen to refetch before resolving, so the list already shows the change when the toast says so. */
  settle?: boolean;
  /** A message for a particular failure (a name clash, say); undefined falls back to `fail`. */
  error?: (e: unknown) => string | undefined;
  /**
   * What the re-entry guard is per: a second run with the same key while one runs is dropped. One hook serving a whole
   * list passes the row's id, so two rows can save at once. Default: one at a time.
   */
  key?: string;
  /** No toasts, either way: work the person did not ask for (marking a task seen). */
  silent?: boolean;
}

/**
 * Runs a change to the workspace: one at a time (per `key`), then refreshes the workspace's data (after a failure too, since part of
 * it may have gone through) and says how it went. Resolves true when it worked; never rejects.
 */
export function useWsAction() {
  const { ws } = useWs();
  const qc = useQueryClient();
  const busy = useRef(new Set<string>());
  const [pending, setPending] = useState(false);
  const alive = useAlive();

  const run = useCallback(async (work: (() => Promise<unknown>) | Promise<unknown>, opts: WsActionOptions = {}): Promise<boolean> => {
    const key = opts.key ?? '';
    if (busy.current.has(key)) {
      // Work handed over already started: it runs on regardless, but its failure must not go unhandled.
      if (typeof work !== 'function') void work.catch(() => undefined);
      return false;
    }
    busy.current.add(key);
    if (alive.current) setPending(true);
    let failure: { e: unknown } | null = null;
    try {
      await (typeof work === 'function' ? work() : work);
    } catch (e) {
      failure = { e };
    }
    // With settle, refreshActive does the refetch (and is awaited); invalidating still marks what is off screen stale.
    void qc.invalidateQueries({ queryKey: keys.ws(ws), ...(opts.settle ? { refetchType: 'none' as const } : {}) });
    if (opts.settle) await refreshActive(qc, ws);
    busy.current.delete(key);
    if (alive.current) setPending(busy.current.size > 0);
    if (opts.silent) { /* nothing to say */ }
    else if (failure) toast(opts.error?.(failure.e) ?? errorMessage(failure.e, opts.fail ?? 'Could not save. Try again.'));
    else if (opts.ok) toast(opts.ok);
    return !failure;
  }, [qc, ws, alive]);

  return { run, pending };
}

/**
 * A value changed in place (a status, a lead, dates): it shows at once and stays until the server has it, and goes back
 * to the server's if the save fails. Changes made while one is saving wait their turn; only the latest is sent.
 */
export function useOptimisticSave<T>(server: T, save: (v: T) => Promise<unknown>, opts: {
  same?: (a: T, b: T) => boolean;
  fail?: string;
  error?: (e: unknown) => string | undefined;
  ok?: string | ((v: T) => string);
} = {}): readonly [T, (v: T) => void] {
  const [value, hold] = usePending(server, opts.same);
  const { run } = useWsAction();
  const latest = useRef({ server, save, opts, hold });
  latest.current = { server, save, opts, hold };
  const turn = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const set = useCallback((v: T) => {
    const mine = ++turn.current;
    const saving = queue.current.then(() => {
      // Overtaken while it waited: the newer value goes instead.
      if (mine !== turn.current) return true;
      const { save: send, opts: o } = latest.current;
      return run(() => send(v), { fail: o.fail, error: o.error, ok: typeof o.ok === 'function' ? o.ok(v) : o.ok });
    });
    queue.current = saving;
    latest.current.hold(v, saving);
    // Holding the server's own value lets go of the held one at once, rather than 4 s after the failure.
    void saving.then((ok) => { if (!ok && mine === turn.current) latest.current.hold(latest.current.server, Promise.resolve()); });
  }, [run]);

  return [value, set] as const;
}

/**
 * Marks the workspace's data stale and waits for what is on screen to refetch, so a change is already there when the
 * toast about it appears. Outside a workspace (sign-in) it does nothing.
 */
export function useWsSettle() {
  const ctx = useWsMaybe();
  const qc = useQueryClient();
  const ws = ctx?.ws;
  return useCallback(async () => {
    if (!ws) return;
    void qc.invalidateQueries({ queryKey: keys.ws(ws), refetchType: 'none' });
    await refreshActive(qc, ws);
  }, [qc, ws]);
}

/**
 * A form's submit: one at a time, busy while it runs, and the failure as `error` to show under the form (a form says
 * what went wrong where you are looking, rather than in a toast). With `settle`, the workspace refetches before it
 * counts as done, as `useWsAction`'s does. `ok` is the toast then; `onDone` gets the result, and runs even when the
 * form has gone by then, since the work went through. `submit` resolves true when it worked.
 */
export function useAsyncForm<T>(submit: () => Promise<T>, opts: {
  /** The message when the error carries none of its own. */
  fallback?: string;
  error?: (e: unknown) => string | undefined;
  settle?: boolean;
  ok?: string | ((r: T) => string);
  onDone?: (r: T) => void;
} = {}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = useRef(false);
  const alive = useAlive();
  const settle = useWsSettle();
  const latest = useRef({ submit, opts, settle });
  latest.current = { submit, opts, settle };

  const run = useCallback(async (): Promise<boolean> => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setError('');
    let r: T;
    try {
      r = await latest.current.submit();
      if (latest.current.opts.settle) await latest.current.settle();
    } catch (e) {
      const o = latest.current.opts;
      if (alive.current) setError(o.error?.(e) ?? errorMessage(e, o.fallback));
      return false;
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
    const { ok, onDone } = latest.current.opts;
    if (ok) toast(typeof ok === 'function' ? ok(r) : ok);
    onDone?.(r);
    return true;
  }, [alive]);

  const onSubmit = useCallback((e: FormEvent) => { e.preventDefault(); void run(); }, [run]);
  const clearError = useCallback(() => setError(''), []);
  return { busy, error, setError, clearError, submit: run, onSubmit };
}
