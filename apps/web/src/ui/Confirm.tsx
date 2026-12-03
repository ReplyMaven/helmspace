import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Modal } from './Popover';

type ConfirmOptions = { title: string; body: ReactNode; action: string; /** The button that backs out (default Cancel). */ cancel?: string };

/** Render `dialog` once; `await ask({...})` resolves true when the person confirms. */
export function useConfirm() {
  const [state, setState] = useState<ConfirmOptions | null>(null);
  const pending = useRef<((ok: boolean) => void) | null>(null);
  // A question replaced by another, or left open when the page goes away, counts as declined.
  const settle = (ok: boolean) => {
    pending.current?.(ok);
    pending.current = null;
  };
  useEffect(() => () => settle(false), []);
  const ask = (o: ConfirmOptions) => new Promise<boolean>((resolve) => {
    settle(false);
    pending.current = resolve;
    setState(o);
  });
  const done = (ok: boolean) => { settle(ok); setState(null); };
  const dialog = (
    <Modal open={state !== null} onClose={() => done(false)} label={state?.title ?? 'Confirm'} width={440}>
      <div className="cf-body">
        <h2>{state?.title}</h2>
        <p>{state?.body}</p>
      </div>
      <div className="dlg-foot">
        <button type="button" className="btn btn-ghost" data-autofocus onClick={() => done(false)}>{state?.cancel ?? 'Cancel'}</button>
        <button type="button" className="btn btn-danger" onClick={() => done(true)}>{state?.action}</button>
      </div>
    </Modal>
  );
  return [ask, dialog] as const;
}
