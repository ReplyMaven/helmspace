import { createContext, useContext, type FormEvent, type ReactNode } from 'react';
import { I } from '../components/icons';
import { keyHandler, useDirtyGuard } from '../hooks';
import { Button, IconButton } from './Button';
import { Crumbs, type Crumb } from './Crumbs';
import { Modal } from './Popover';

/** The close a dialog's parts call: guarded, so unsaved input is asked about (or kept) first. */
const CloseContext = createContext<() => void>(() => {});
export const useDialogClose = () => useContext(CloseContext);
/** The close that never asks: Cancel, the explicit "throw it away". */
const DiscardContext = createContext<() => void>(() => {});

type Guard = {
  /** Something typed that would be lost. */
  dirty: boolean;
  /** `confirm` asks before discarding (the default); `keep` keeps a draft and says so (New task). */
  mode?: 'confirm' | 'keep';
  onKeep?: () => void;
  /** The question, when `confirm`. */
  confirm?: { title?: string; body?: string; action?: string; cancel?: string };
};

/**
 * Every dialog: a sheet on phones, Escape and the × close it, a click on the backdrop too unless something typed would
 * be lost. With `guard`, closing with unsaved input asks first (or keeps the draft).
 */
function DialogRoot({ open = true, onClose, label, width, className, guard, children }: {
  open?: boolean; onClose: () => void; label: string; width?: number; className?: string; guard?: Guard; children: ReactNode;
}) {
  const g = useDirtyGuard({ dirty: guard?.dirty ?? false, onClose, mode: guard?.mode ?? 'confirm', onKeep: guard?.onKeep, confirm: guard?.confirm });
  return (
    <CloseContext.Provider value={g.dismiss}>
      <DiscardContext.Provider value={onClose}>
      <Modal open={open} onClose={g.dismiss} label={label} width={width} className={className} guardBackdrop={g.guardBackdrop}>
        {children}
      </Modal>
      {g.dialog}
      </DiscardContext.Provider>
    </CloseContext.Provider>
  );
}

/** The dialog's ×. `focus` starts focus on it (a sheet with nothing to type in). */
function Close({ focus, className }: { focus?: boolean; className?: string }) {
  const close = useDialogClose();
  return <IconButton label="Close" title={false} icon={I.x} iconSize={12} size="md" className={className} onClick={close} data-autofocus={focus || undefined} />;
}

/** A title (or the crumbs to it) and the ×. */
function Head({ title, crumbs, focusClose, children }: { title?: ReactNode; crumbs?: Crumb[]; focusClose?: boolean; children?: ReactNode }) {
  return (
    <div className={crumbs ? 'dlg-head crumbed' : 'dlg-head'}>
      {crumbs ? <Crumbs items={crumbs} heading="h2" /> : <h2>{title}</h2>}
      {children}
      <Close focus={focusClose} />
    </div>
  );
}

function Body({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={className ? `dlg-body ${className}` : 'dlg-body'}>{children}</div>;
}

/** The filled footer: actions on the right, `start` (a note, a quiet action) on the left. */
function Foot({ start, children }: { start?: ReactNode; children: ReactNode }) {
  return (
    <div className="dlg-foot">
      {start && <div className="dlg-foot-start">{start}</div>}
      {children}
    </div>
  );
}

/** Cancel always closes, without asking: it is the explicit "throw it away". */
function Cancel({ label = 'Cancel' }: { label?: string }) {
  const discard = useContext(DiscardContext);
  return <Button variant="ghost" onClick={discard}>{label}</Button>;
}

export const Dialog = Object.assign(DialogRoot, { Head, Body, Foot, Close, Cancel });

/** What `useAsyncForm` hands a FormDialog. */
type FormState = { busy: boolean; onSubmit: (e?: FormEvent) => void };

/**
 * A dialog that is one form: a title, the fields, then Cancel and the main action. Enter in a one-line field and ⌘↵
 * anywhere submit; the main action waits while it saves. Unsaved input is asked about before it closes.
 */
export function FormDialog({ title, crumbs, label, width = 460, onClose, form, canSubmit = true, submitLabel, busyLabel, cancelLabel, dirty = false, guard, start, bodyClassName, className, children }: {
  title?: string; crumbs?: Crumb[]; label?: string; width?: number; onClose: () => void;
  form: FormState; canSubmit?: boolean; submitLabel: string; busyLabel?: string;
  /** "Done" once something already went through (a run started), so leaving loses nothing. */
  cancelLabel?: string;
  dirty?: boolean; guard?: Omit<Guard, 'dirty'>;
  start?: ReactNode; bodyClassName?: string; className?: string; children: ReactNode;
}) {
  const keys = keyHandler<HTMLFormElement>({ modEnter: (e) => e.currentTarget.requestSubmit() });
  return (
    <Dialog onClose={onClose} label={label ?? title ?? 'Dialog'} width={width} className={className} guard={{ dirty, ...guard }}>
      <form onSubmit={form.onSubmit} onKeyDown={(e) => { if (!e.defaultPrevented) keys(e); }}>
        <Dialog.Head title={title} crumbs={crumbs} />
        <Dialog.Body className={bodyClassName}>{children}</Dialog.Body>
        <Dialog.Foot start={start}>
          <Dialog.Cancel label={cancelLabel} />
          <Button type="submit" variant="primary" disabled={!canSubmit || form.busy}>{form.busy ? (busyLabel ?? submitLabel) : submitLabel}</Button>
        </Dialog.Foot>
      </form>
    </Dialog>
  );
}

