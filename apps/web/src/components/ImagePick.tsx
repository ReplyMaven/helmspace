import { useMutation } from '@tanstack/react-query';
import { useRef, type ReactNode } from 'react';
import { api } from '../api';
import { squareImage } from '../images';
import { errorMessage } from '../lib';
import { toast } from '../toast';

const UNREADABLE = 'Could not read that image';

/** A square picture beside Add or Change, and Remove: a workspace's logo or your photo. */
export function ImagePick({ what, image, has, busy, onPick, onRemove }: {
  what: 'logo' | 'photo'; image: ReactNode; has: boolean; busy?: boolean; onPick: (file: File) => void; onRemove: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="img-pick">
      {image}
      <div className="img-pick-actions">
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => input.current?.click()}>{has ? `Change ${what}` : `Add a ${what}`}</button>
        {has && <button type="button" className="btn btn-ghost" disabled={busy} onClick={onRemove}>Remove</button>}
      </div>
      <input ref={input} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={(e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) onPick(file);
      }} />
    </div>
  );
}

/** Puts a picked image, cropped square, at `path`, or removes it (null). Failures show in a toast naming `what`. */
export function useImageUpload(path: string, what: string, onSuccess: () => Promise<unknown>) {
  return useMutation({
    mutationFn: async (file: File | null) => {
      if (!file) return api.del(path);
      const blob = await squareImage(file).catch(() => { throw new Error(UNREADABLE); });
      return api.put(path, blob);
    },
    onSuccess,
    onError: (err, file) => toast(errorMessage(err, err.message === UNREADABLE ? UNREADABLE : `Could not ${file ? 'change' : 'remove'} ${what}`)),
  });
}
