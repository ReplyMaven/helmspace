import type { ReactNode } from 'react';
import { useConfirm } from '../ui/Confirm';
import { toast } from '../toast';

/**
 * Closing a dialog that holds unsaved input. `confirm` asks first and closes only on yes; `keep` hands the draft to
 * `onKeep`, says "Draft kept" and closes, so one key never throws away what was typed. With nothing typed it just
 * closes. Pass `dismiss` as the dialog's onClose, `guardBackdrop` to its Modal, and render `dialog`.
 */
export function useDirtyGuard({ dirty, onClose, mode, onKeep, confirm }: {
  dirty: boolean;
  onClose: () => void;
  mode: 'confirm' | 'keep';
  onKeep?: () => void;
  /** The question, in confirm mode. `cancel` is the button that goes back to the form (default Cancel). */
  confirm?: { title?: string; body?: string; action?: string; cancel?: string };
}): { dismiss: () => void; guardBackdrop: boolean; dialog: ReactNode } {
  const [ask, dialog] = useConfirm();
  const dismiss = () => {
    if (!dirty) return onClose();
    if (mode === 'keep') {
      onKeep?.();
      toast('Draft kept');
      return onClose();
    }
    void ask({
      title: confirm?.title ?? 'Discard changes?',
      body: confirm?.body ?? 'What you typed here will be lost.',
      action: confirm?.action ?? 'Discard',
      ...(confirm?.cancel ? { cancel: confirm.cancel } : {}),
    }).then((yes) => { if (yes) onClose(); });
  };
  return { dismiss, guardBackdrop: dirty, dialog };
}
